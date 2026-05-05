import { NextResponse } from 'next/server';
import { getActiveGroupId } from '@/lib/groups/storage';
import { enqueueMissingEmbeddingJobs, enqueueMissingExtractTextJobs, processBookIndexJobs, syncBookSearchIndex } from '@/lib/books/indexer';
import { getBookIndexWorker } from '@/lib/books/indexWorker';
import { getEmbeddingProviderConfig } from '@/lib/books/embeddingProvider';
import { cleanupStaleBookEmbeddings, exportBookSearchDbSnapshot, getBookSearchEvalSetSummary, getBookSearchStats, upsertBookSearchEvalQuery } from '@/lib/books/searchDb';
import { runBookSearchEvaluation } from '@/lib/books/searchService';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-search-index');

export async function GET() {
  try {
    const groupId = getActiveGroupId();
    const embeddingConfig = getEmbeddingProviderConfig();
    return NextResponse.json({
      stats: getSearchStats(groupId),
      embeddings: embeddingConfig,
      worker: getBookIndexWorker().getStatus(),
      evalSet: getBookSearchEvalSetSummary(groupId),
    });
  } catch (error) {
    logger.error('Search index stats error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action');
    const groupId = getActiveGroupId();
    const embeddingConfig = getEmbeddingProviderConfig();
    const startedAt = Date.now();

    if (action === 'rebuild') {
      const result = syncBookSearchIndex(groupId);
      const queueEmbeddings = searchParams.get('embeddings') === '1';
      const queueExtractText = searchParams.get('extractText') === '1';
      const queuedEmbeddingJobs = queueEmbeddings ? enqueueMissingEmbeddingJobs(groupId, parseLimit(searchParams.get('queueLimit'), 1000)) : 0;
      const queuedExtractTextJobs = queueExtractText ? enqueueMissingExtractTextJobs(groupId, parseLimit(searchParams.get('extractLimit'), 200)) : 0;
      return NextResponse.json({
        success: true,
        ...result,
        queuedEmbeddingJobs,
        queuedExtractTextJobs,
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'enqueue-embeddings') {
      const queuedEmbeddingJobs = enqueueMissingEmbeddingJobs(groupId, parseLimit(searchParams.get('limit'), 1000));
      return NextResponse.json({
        success: true,
        queuedEmbeddingJobs,
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'enqueue-extract-text') {
      const queuedExtractTextJobs = enqueueMissingExtractTextJobs(groupId, parseLimit(searchParams.get('limit'), 200));
      return NextResponse.json({
        success: true,
        queuedExtractTextJobs,
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'cleanup-embeddings') {
      if (!embeddingConfig.enabled || !embeddingConfig.model) {
        return NextResponse.json({ error: 'Embedding provider disabled' }, { status: 400 });
      }
      const cleanup = cleanupStaleBookEmbeddings({
        groupId,
        activeModel: embeddingConfig.model,
        activeDimensions: embeddingConfig.dimensions,
      });
      return NextResponse.json({
        success: true,
        cleanup,
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'export-db') {
      const exported = await exportBookSearchDbSnapshot();
      return NextResponse.json({
        success: true,
        export: exported,
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'process-jobs') {
      const result = await processBookIndexJobs(parseLimit(searchParams.get('limit'), 20));
      return NextResponse.json({
        success: true,
        ...result,
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'save-eval-query') {
      const body = await req.json().catch(() => ({})) as EvalQueryPayload;
      const saved = upsertBookSearchEvalQuery({
        groupId,
        query: typeof body.query === 'string' ? body.query : '',
        expectedBookIds: parseExpectedBookIds(body.expectedBookIds),
        ...(typeof body.manualRating === 'number' && Number.isFinite(body.manualRating) ? { manualRating: body.manualRating } : {}),
      });
      return NextResponse.json({
        success: true,
        saved,
        evalSet: getBookSearchEvalSetSummary(groupId),
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'run-eval') {
      const evalResult = await runBookSearchEvaluation(groupId);
      return NextResponse.json({
        success: true,
        evalResult,
        evalSet: getBookSearchEvalSetSummary(groupId),
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        durationMs: Date.now() - startedAt,
      });
    }

    if (action === 'start-worker') {
      return NextResponse.json({
        success: true,
        worker: getBookIndexWorker().start(),
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
      });
    }

    if (action === 'stop-worker') {
      return NextResponse.json({
        success: true,
        worker: getBookIndexWorker().stop(),
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
      });
    }

    if (action === 'pause-worker') {
      return NextResponse.json({
        success: true,
        worker: getBookIndexWorker().pause(),
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
      });
    }

    if (action === 'resume-worker') {
      return NextResponse.json({
        success: true,
        worker: getBookIndexWorker().resume(),
        stats: getSearchStats(groupId),
        embeddings: embeddingConfig,
        evalSet: getBookSearchEvalSetSummary(groupId),
      });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    logger.error('Search index rebuild error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

function getSearchStats(groupId: string) {
  const embeddingConfig = getEmbeddingProviderConfig();
  return getBookSearchStats(groupId, embeddingConfig.model, embeddingConfig.dimensions);
}

function parseLimit(value: string | null, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(5000, Math.floor(parsed)));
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
