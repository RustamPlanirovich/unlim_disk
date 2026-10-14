import { NextResponse, type NextRequest } from 'next/server';
import { resolveGroupId } from '@/lib/groups/storage';
import { cancelPendingJobsByType, enqueueAiMetadataJobs, enqueueCaptionSyncJobs, enqueueCategorizeJobs, enqueueMissingCoverJobs, enqueueMissingEmbeddingJobs, enqueueMissingExtractTextJobs, enqueueMissingMetadataJobs, processBookIndexJobs, requeueStuckBookIndexJobs, retryFailedIndexJobs, syncBookSearchIndex } from '@/lib/books/indexer';
import { getBookIndexWorker } from '@/lib/books/indexWorker';
import { getEmbeddingProviderConfig } from '@/lib/books/embeddingProvider';
import type { ExtendedBookSearchStats } from '@/lib/books/searchDb';
import { cleanupStaleBookEmbeddings, exportBookSearchDbSnapshot, getBookSearchEvalSetSummary, getDefaultSearchWeights, getExtendedBookSearchStats, getSearchWeights, listEditionGroups, listFailedIndexJobs, setSearchWeights, upsertBookSearchEvalQuery } from '@/lib/books/searchDb';
import { rebuildEditionGroups } from '@/lib/books/deduplicator';
import { runBookSearchEvaluation } from '@/lib/books/searchService';
import { buildCategoryTaxonomy, getCategoryTaxonomy, MAX_TAXONOMY_ROUNDS, MAX_TAXONOMY_SAMPLE_SIZE } from '@/lib/books/categoryTaxonomy';
import { createLogger } from '@/lib/logger';
import { requireAdmin } from '@/lib/auth/access';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-search-index');

/*
 * Upper bounds for the numbers this route takes from the query string. There
 * used to be one bound for all of them, 100 000, which is harmless for some
 * and an open cheque for others:
 *
 * - ENQUEUE_LIMIT_MAX — `enqueue-*` and `rebuild` only *queue* work. The
 *   worker spends it in the background, where it can be paused, stopped or
 *   cancelled per disk, and the panel asks for "everything" (100 000) on
 *   purpose. Unchanged.
 * - PROCESS_JOBS_MAX — `process-jobs` runs the jobs inside this request,
 *   synchronously, one paid call per AI job, with nothing to stop it short of
 *   a restart. A manual nudge, so a small batch: the worker does the volume.
 * - build-categories — every round is one paid request with a sample-sized
 *   prompt; capped at what buildCategoryTaxonomy itself accepts.
 * - FAILED_LIST_MAX — a read; bounded so the failure list stays one response.
 */
const ENQUEUE_LIMIT_MAX = 100_000;
const PROCESS_JOBS_MAX = 50;
const FAILED_LIST_MAX = 5_000;

/** A ?groupId naming a disk that is not in the config is a bad request. */
function unknownGroupResponse() {
  return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
}

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { searchParams } = new URL(req.url);
    // Without ?groupId this stays what it was: the active disk. With it the
    // analytics screen can read the stats and queues of any configured disk,
    // instead of being pinned to whichever one happens to be active.
    const groupId = resolveGroupId(searchParams.get('groupId'));
    if (!groupId) return unknownGroupResponse();

    // The failure list is asked for by name rather than folded into the stats:
    // the analytics page polls this endpoint every three seconds, and hundreds
    // of unreadable files do not belong in every poll.
    if (searchParams.get('failed') === '1') {
      return NextResponse.json({ failed: await listFailedIndexJobs(groupId, parseLimit(searchParams.get('limit'), 500, FAILED_LIST_MAX)) });
    }

    const embeddingConfig = getEmbeddingProviderConfig();
    return NextResponse.json({
      stats: await getSearchStats(groupId),
      embeddings: embeddingConfig,
      worker: getBookIndexWorker().getStatus(),
      evalSet: getBookSearchEvalSetSummary(groupId),
      weights: getSearchWeights(groupId),
      defaultWeights: getDefaultSearchWeights(),
      editionGroups: listEditionGroups(groupId).slice(0, 50),
      taxonomy: getCategoryTaxonomy(groupId),
    });
  } catch (error) {
    logger.error('Search index stats error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action');
    const groupId = resolveGroupId(searchParams.get('groupId'));
    if (!groupId) return unknownGroupResponse();
    const startedAt = Date.now();

    // A crashed worker leaves jobs in 'running', and enqueueing skips book ids that
    // already have one. Sweep first so an enqueue can never be a silent no-op.
    if (action?.startsWith('enqueue-') === true || action === 'rebuild') {
      const requeued = await requeueStuckBookIndexJobs();
      if (requeued > 0) logger.info('Requeued stale running jobs', { requeued, action });
    }

    if (action === 'rebuild') {
      const result = await syncBookSearchIndex(groupId);
      const queueEmbeddings = searchParams.get('embeddings') === '1';
      const queueExtractText = searchParams.get('extractText') === '1';
      const queuedEmbeddingJobs = queueEmbeddings ? await enqueueMissingEmbeddingJobs(groupId, parseLimit(searchParams.get('queueLimit'), 1000, ENQUEUE_LIMIT_MAX)) : 0;
      const queuedExtractTextJobs = queueExtractText ? await enqueueMissingExtractTextJobs(groupId, parseLimit(searchParams.get('extractLimit'), 200, ENQUEUE_LIMIT_MAX)) : 0;
      return indexActionResponse(groupId, startedAt, {
        ...result,
        queuedEmbeddingJobs,
        queuedExtractTextJobs,
      });
    }

    if (action === 'enqueue-embeddings') {
      const queuedEmbeddingJobs = await enqueueMissingEmbeddingJobs(groupId, parseLimit(searchParams.get('limit'), 1000, ENQUEUE_LIMIT_MAX));
      return indexActionResponse(groupId, startedAt, { queuedEmbeddingJobs });
    }

    if (action === 'cancel-embeddings') {
      const cancelledJobs = await cancelPendingJobsByType('embedding', groupId);
      return indexActionResponse(groupId, startedAt, { cancelledJobs });
    }

    if (action === 'enqueue-extract-text') {
      const queuedExtractTextJobs = await enqueueMissingExtractTextJobs(groupId, parseLimit(searchParams.get('limit'), 200, ENQUEUE_LIMIT_MAX));
      return indexActionResponse(groupId, startedAt, { queuedExtractTextJobs });
    }

    if (action === 'cancel-extract-text') {
      const cancelledJobs = await cancelPendingJobsByType('extract-text', groupId);
      return indexActionResponse(groupId, startedAt, { cancelledJobs });
    }

    if (action === 'enqueue-cover') {
      const queuedCoverJobs = await enqueueMissingCoverJobs(groupId, parseLimit(searchParams.get('limit'), 500, ENQUEUE_LIMIT_MAX));
      return indexActionResponse(groupId, startedAt, { queuedCoverJobs });
    }

    if (action === 'cancel-cover') {
      const cancelledJobs = await cancelPendingJobsByType('cover', groupId);
      return indexActionResponse(groupId, startedAt, { cancelledJobs });
    }

    if (action === 'enqueue-metadata') {
      const queuedMetadataJobs = await enqueueMissingMetadataJobs(groupId, parseLimit(searchParams.get('limit'), 500, ENQUEUE_LIMIT_MAX));
      return indexActionResponse(groupId, startedAt, { queuedMetadataJobs });
    }

    if (action === 'cancel-metadata') {
      const cancelledJobs = await cancelPendingJobsByType('extract-metadata', groupId);
      return indexActionResponse(groupId, startedAt, { cancelledJobs });
    }

    if (action === 'enqueue-ai-metadata') {
      const queuedAiMetadataJobs = await enqueueAiMetadataJobs(groupId, parseLimit(searchParams.get('limit'), 500, ENQUEUE_LIMIT_MAX));
      return indexActionResponse(groupId, startedAt, { queuedAiMetadataJobs });
    }

    if (action === 'enqueue-captions') {
      const queuedCaptionJobs = await enqueueCaptionSyncJobs(groupId, parseLimit(searchParams.get('limit'), 500, ENQUEUE_LIMIT_MAX));
      return indexActionResponse(groupId, startedAt, { queuedCaptionJobs });
    }

    if (action === 'cancel-captions') {
      const cancelledJobs = await cancelPendingJobsByType('caption-sync', groupId);
      return indexActionResponse(groupId, startedAt, { cancelledJobs });
    }

    // Рубрикатор собирается отдельно от раскладки: это несколько запросов к
    // модели на всю библиотеку, а не на книгу, и пересобирать его при каждом
    // прогоне очереди не нужно.
    if (action === 'build-categories') {
      const taxonomy = await buildCategoryTaxonomy(groupId, {
        ...(searchParams.get('rounds') !== null ? { rounds: parseLimit(searchParams.get('rounds'), 3, MAX_TAXONOMY_ROUNDS) } : {}),
        ...(searchParams.get('sample') !== null ? { sampleSize: parseLimit(searchParams.get('sample'), 400, MAX_TAXONOMY_SAMPLE_SIZE) } : {}),
      });
      return indexActionResponse(groupId, startedAt, { taxonomy });
    }

    if (action === 'enqueue-categorize') {
      const queuedCategorizeJobs = await enqueueCategorizeJobs(groupId, parseLimit(searchParams.get('limit'), 500, ENQUEUE_LIMIT_MAX));
      return indexActionResponse(groupId, startedAt, { queuedCategorizeJobs });
    }

    if (action === 'cancel-categorize') {
      const cancelledJobs = await cancelPendingJobsByType('categorize', groupId);
      return indexActionResponse(groupId, startedAt, { cancelledJobs });
    }

    if (action === 'cancel-ai-metadata') {
      const cancelledJobs = await cancelPendingJobsByType('ai-metadata', groupId);
      return indexActionResponse(groupId, startedAt, { cancelledJobs });
    }

    // Re-reads files that failed before, the way back in from the enqueue
    // guard that now skips permanently broken books.
    if (action === 'retry-failed') {
      const bookId = Number(searchParams.get('bookId'));
      const retriedJobs = Number.isFinite(bookId) && bookId > 0
        ? await retryFailedIndexJobs(groupId, bookId)
        : await retryFailedIndexJobs(groupId);
      return indexActionResponse(groupId, startedAt, { retriedJobs });
    }

    if (action === 'rebuild-editions') {
      const result = await rebuildEditionGroups(groupId);
      return indexActionResponse(groupId, startedAt, {
        editions: result,
        editionGroups: listEditionGroups(groupId).slice(0, 50),
      });
    }

    if (action === 'set-weights') {
      const body = await req.json().catch(() => ({})) as Partial<{ keyword: number; semantic: number; metadata: number; exact: number; content: number }>;
      const weights = setSearchWeights(groupId, body);
      return indexActionResponse(groupId, startedAt, {
        weights,
        defaultWeights: getDefaultSearchWeights(),
      });
    }

    if (action === 'reset-weights') {
      const weights = setSearchWeights(groupId, getDefaultSearchWeights());
      return indexActionResponse(groupId, startedAt, { weights, defaultWeights: getDefaultSearchWeights() });
    }

    if (action === 'cleanup-embeddings') {
      const embeddingConfig = getEmbeddingProviderConfig();
      if (!embeddingConfig.enabled || !embeddingConfig.model) {
        return NextResponse.json({ error: 'Embedding provider disabled' }, { status: 400 });
      }
      const cleanup = await cleanupStaleBookEmbeddings({
        groupId,
        activeModel: embeddingConfig.model,
        activeDimensions: embeddingConfig.dimensions,
      });
      return indexActionResponse(groupId, startedAt, { cleanup });
    }

    if (action === 'export-db') {
      const exported = await exportBookSearchDbSnapshot();
      return indexActionResponse(groupId, startedAt, { export: exported });
    }

    if (action === 'process-jobs') {
      const result = await processBookIndexJobs(parseLimit(searchParams.get('limit'), 20, PROCESS_JOBS_MAX));
      return indexActionResponse(groupId, startedAt, result);
    }

    if (action === 'save-eval-query') {
      const body = await req.json().catch(() => ({})) as EvalQueryPayload;
      const saved = upsertBookSearchEvalQuery({
        groupId,
        query: typeof body.query === 'string' ? body.query : '',
        expectedBookIds: parseExpectedBookIds(body.expectedBookIds),
        ...(typeof body.manualRating === 'number' && Number.isFinite(body.manualRating) ? { manualRating: body.manualRating } : {}),
      });
      return indexActionResponse(groupId, startedAt, {
        saved,
      });
    }

    if (action === 'run-eval') {
      const evalResult = await runBookSearchEvaluation(groupId);
      return indexActionResponse(groupId, startedAt, {
        evalResult,
      });
    }

    if (action === 'start-worker') {
      return indexActionResponse(groupId, startedAt, {
        worker: getBookIndexWorker().start(),
      });
    }

    if (action === 'stop-worker') {
      return indexActionResponse(groupId, startedAt, {
        worker: getBookIndexWorker().stop(),
      });
    }

    if (action === 'pause-worker') {
      return indexActionResponse(groupId, startedAt, {
        worker: getBookIndexWorker().pause(),
      });
    }

    if (action === 'resume-worker') {
      return indexActionResponse(groupId, startedAt, {
        worker: getBookIndexWorker().resume(),
      });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    logger.error('Search index rebuild error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

function getSearchStats(groupId: string): Promise<ExtendedBookSearchStats> {
  const embeddingConfig = getEmbeddingProviderConfig();
  return getExtendedBookSearchStats(groupId, embeddingConfig.model, embeddingConfig.dimensions);
}

async function indexActionResponse(groupId: string, startedAt: number, extra: object = {}) {
  const embeddingConfig = getEmbeddingProviderConfig();
  return NextResponse.json({
    success: true,
    ...extra,
    stats: await getSearchStats(groupId),
    embeddings: embeddingConfig,
    worker: getBookIndexWorker().getStatus(),
    evalSet: getBookSearchEvalSetSummary(groupId),
    weights: getSearchWeights(groupId),
    defaultWeights: getDefaultSearchWeights(),
    taxonomy: getCategoryTaxonomy(groupId),
    durationMs: Date.now() - startedAt,
  });
}

/**
 * A positive count from the query string, clamped to `max` (see the bounds at
 * the top). An absent parameter means the fallback: `Number(null)` is 0, which
 * used to clamp up to 1 — so `?failed=1` without a limit listed one failure,
 * not the 500 its default promised.
 */
function parseLimit(value: string | null, fallback: number, max: number): number {
  if (value === null || value.trim() === '') return Math.min(fallback, max);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return Math.min(fallback, max);
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

interface EvalQueryPayload {
  query?: unknown;
  expectedBookIds?: unknown;
  manualRating?: unknown;
}

function parseExpectedBookIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.map(Number).filter(Number.isFinite);
}
