import { fillEmptyFileMetadata, listDiskFileRows, updateFileMetadata } from '@/lib/diskIndex/db';
import { invalidateDiskIndexCache, queueIndexBackup } from '@/lib/diskIndex/storage';
import { syncBookCaption } from './captionSync';
import { upsertEmbedding } from './embeddingStore';
import { getBook, getBooksByIds, listBookIds, type BookRow } from './bookStore';
import {
  FILE_READING_JOB_TYPES,
  claimJobs,
  deferJob,
  deletePendingJobsForGroup,
  enqueueJobs,
  markJobDone,
  markJobFailed,
  requeueStuckJobs,
  retryFailedJobs,
  touchJob,
  type IndexJob,
} from './jobStore';
export { cancelPendingJobsByType, requeueStuckJobs as requeueStuckBookIndexJobs, retryFailedJobs as retryFailedIndexJobs } from './jobStore';
import { createLogger } from '@/lib/logger';
import { buildEmbeddingContent, contentHash, createEmbeddingProvider, getEmbeddingProviderConfig, isEmbeddingProviderEnabled, type EmbeddingRequest } from './embeddingProvider';
import { extractBookText, getBookExtension } from './textExtractor';
import { coverCacheKey, hasCachedCover, withCoverCache } from './coverCache';
import { PERMANENT_PREFIX } from './zipRange';
import { canHaveCover, loadBookCover } from './coverService';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES } from './types';
import {
  applyPartialBookMetadata,
  getBookSearchDb,
  markBookSearchItemsDeleted,
  markMissingBooksDeleted,
  recordBookSearchRebuild,
  type BookSearchDocument,
  upsertBookSearchDocuments,
  getBookSearchFlag,
  markBookEmbedded,
  setBookSearchFlag,
  updateBookExtractedText,
} from './searchDb';
import { extractBookMetadata } from './metadataExtractor';
import { proposeBookDisplayName } from './displayName';
import { getCategoryTaxonomy, taxonomyCategoryIds, type CategoryTaxonomy } from './categoryTaxonomy';
import { classifyBooksIntoCategories, type CategorizeBookInput } from './bookCategorizer';
import { isLlmProviderEnabled } from './llmProvider';
import { enrichBookMetadata, isAiMetadataProviderEnabled } from './aiMetadataProvider';

const logger = createLogger('book-indexer');

/** Above this a single book is worth investigating, not just counting. */
const SLOW_METADATA_JOB_MS = 30_000;

interface DiskBookRow {
  id: number;
  group_id: string;
  name: string;
  path: string;
  size: number | null;
  mime_type: string | null;
  description: string | null;
  author: string | null;
  year: string | null;
  cover_url: string | null;
  category: string | null;
  is_chunked: number | null;
  chunk_ids: string | null;
  tags: string | null;
  deleted_at: number | null;
}

export interface BookIndexSyncResult {
  indexed: number;
  deleted: number;
}

export interface BookIndexJobResult {
  processed: number;
  completed: number;
  failed: number;
  disabled: boolean;
}

export async function syncBookSearchIndex(groupId: string): Promise<BookIndexSyncResult> {
  const rows = await listDiskFileRows(groupId);

  const books = rows.filter(isBookRow).map(rowToBookSearchDocument);
  await upsertBookSearchDocuments(books);
  const deleted = await markMissingBooksDeleted(groupId, books.map(book => book.id));
  recordBookSearchRebuild(groupId);
  return { indexed: books.length, deleted };
}

export async function syncBookSearchIndexForIds(groupId: string, ids: number[]): Promise<BookIndexSyncResult> {
  const uniqueIds = [...new Set(ids.filter(Number.isFinite))];
  if (uniqueIds.length === 0) return { indexed: 0, deleted: 0 };

  const rows = await listDiskFileRows(groupId, uniqueIds);

  const books = rows.filter(isBookRow).map(rowToBookSearchDocument);
  await upsertBookSearchDocuments(books);
  const indexedIds = new Set(books.map(book => book.id));
  const deleted = await markBookSearchItemsDeleted(groupId, uniqueIds.filter(id => !indexedIds.has(id)));
  return { indexed: books.length, deleted };
}

export async function removeBookSearchIndexItems(groupId: string, ids: number[]): Promise<number> {
  return markBookSearchItemsDeleted(groupId, [...new Set(ids.filter(Number.isFinite))]);
}

/**
 * Filling a book's metadata invalidates its vector, and re-embedding it right
 * away is usually what you want — but a model switch turns that into thousands
 * of paid calls nobody asked for, in the middle of a backfill. Off means the
 * vectors are refreshed when someone runs Embeddings deliberately.
 */
const AUTO_EMBED_ON_METADATA = process.env['BOOK_AUTO_EMBED_ON_METADATA'] !== '0';

export async function queueBookIndexJobs(
  groupId: string,
  bookId: number,
  types: string[] = ['fts-refresh', 'embedding'],
): Promise<void> {
  for (const type of types) {
    if (type === 'embedding' && !AUTO_EMBED_ON_METADATA) continue;
    await enqueueBookIndexJobs(groupId, [bookId], type, 100);
  }
}

export async function enqueueMissingEmbeddingJobs(groupId: string, limit = 1000): Promise<number> {
  const embeddingConfig = getEmbeddingProviderConfig();
  if (!embeddingConfig.enabled) return 0;
  const modelClause = embeddingConfig.dimensions == null
    ? `AND (embedding_model IS NULL OR embedding_model = '' OR embedding_model <> $2)`
    : `AND (
        embedding_model IS NULL
        OR embedding_model = ''
        OR embedding_model <> $2
        OR embedding_dimensions IS NULL
        OR embedding_dimensions <> $3
      )`;
  const ids = await listBookIds(`
    SELECT id
    FROM book_documents
    WHERE group_id = $1
      AND deleted_at IS NULL
      ${modelClause}
    ORDER BY metadata_score DESC, updated_at DESC
    LIMIT $4
  `, [groupId, embeddingConfig.model, embeddingConfig.dimensions, limit]);
  return enqueueBookIndexJobs(groupId, ids, 'embedding', 120);
}

export async function enqueueMissingExtractTextJobs(groupId: string, limit = 200): Promise<number> {
  const ids = await listBookIds(`
    SELECT id
    FROM book_documents
    WHERE group_id = $1
      AND deleted_at IS NULL
      AND extracted_text = ''
    ORDER BY metadata_score DESC, updated_at DESC
    LIMIT $2
  `, [groupId, limit]);
  return enqueueBookIndexJobs(groupId, ids, 'extract-text', 160);
}

/**
 * Queues cover extraction for books whose cover is not cached yet, so the grid
 * is served from disk instead of paying several Telegram round trips per card
 * the first time someone scrolls past it.
 */
export async function enqueueMissingCoverJobs(groupId: string, limit = 500): Promise<number> {
  // EPUB, PDF and DjVu: the first two carry or can be made to carry a cover,
  // the third is rendered by ddjvu. A disk of scans used to queue nothing here,
  // because the filter named EPUB alone.
  const ids = await listBookIds(`
    SELECT id
    FROM book_documents
    WHERE group_id = $1
      AND deleted_at IS NULL
      AND (
        lower(filename) LIKE '%.epub'
        OR lower(filename) LIKE '%.pdf'
        OR lower(filename) LIKE '%.djvu'
        OR lower(filename) LIKE '%.djv'
      )
    ORDER BY metadata_score DESC, updated_at DESC
  `, [groupId]);

  const pending: number[] = [];
  for (const id of ids) {
    if (pending.length >= limit) break;
    if (!hasCachedCover(coverCacheKey(groupId, id))) pending.push(id);
  }
  return enqueueBookIndexJobs(groupId, pending, 'cover', 170);
}

/**
 * Queues caption writes for books whose metadata never made it to Telegram —
 * everything indexed before captions were written back. The job itself is a
 * no-op when the caption already agrees, so a too-wide sweep costs reads
 * rather than writes.
 */
export async function enqueueCaptionSyncJobs(groupId: string, limit = 500): Promise<number> {
  resumeCaptionSync(groupId);
  const ids = await listBookIds(`
    SELECT id
    FROM book_documents
    WHERE group_id = $1
      AND deleted_at IS NULL
      AND (
        (author IS NOT NULL AND author <> '')
        OR (year IS NOT NULL AND year <> '')
        OR (description IS NOT NULL AND description <> '')
      )
    ORDER BY updated_at DESC
    LIMIT $2
  `, [groupId, limit]);
  return enqueueBookIndexJobs(groupId, ids, 'caption-sync', 200);
}

export async function enqueueMissingMetadataJobs(groupId: string, limit = 500): Promise<number> {
  const ids = await listBookIds(`
    SELECT id
    FROM book_documents
    WHERE group_id = $1
      AND deleted_at IS NULL
      AND (
        author IS NULL OR author = ''
        OR description IS NULL OR description = ''
        OR year IS NULL OR year = ''
        -- Имя без единой буквы (156686.epub) — повод перечитать файл даже
        -- когда все поля уже заполнены: название оттуда станет именем.
        OR regexp_replace(filename, '\\.[A-Za-z0-9]{1,8}$', '') !~ '[[:alpha:]]'
      )
    ORDER BY metadata_score ASC, updated_at DESC
    LIMIT $2
  `, [groupId, limit]);
  return enqueueBookIndexJobs(groupId, ids, 'extract-metadata', 150);
}

export async function enqueueAiMetadataJobs(groupId: string, limit = 500): Promise<number> {
  const ids = await listBookIds(`
    SELECT id
    FROM book_documents
    WHERE group_id = $1
      AND deleted_at IS NULL
      AND (
        (description IS NULL OR description = '')
        OR (tags_json IS NULL OR tags_json = '' OR tags_json = '[]')
      )
      AND (
        (title IS NOT NULL AND title <> '')
        OR extracted_text <> ''
      )
    ORDER BY metadata_score ASC, updated_at DESC
    LIMIT $2
  `, [groupId, limit]);
  return enqueueBookIndexJobs(groupId, ids, 'ai-metadata', 200);
}

/**
 * Ставит в очередь раскладку по рубрикатору.
 *
 * Берутся книги без категории и книги с категорией, которой в рубрикаторе нет:
 * так повторный прогон переразложит остатки от прежнего списка категорий, а
 * выбранное человеком из того же каталога останется как есть.
 */
export async function enqueueCategorizeJobs(groupId: string, limit = 500): Promise<number> {
  const taxonomy = getCategoryTaxonomy(groupId);
  if (!taxonomy) throw new Error('Рубрикатор не собран: сначала нажмите «Рубрикатор»');
  const ids = await listBookIds(`
    SELECT id
    FROM book_documents
    WHERE group_id = $1
      AND deleted_at IS NULL
      AND (
        category IS NULL
        OR category = ''
        OR NOT (category = ANY($3::text[]))
      )
    ORDER BY metadata_score DESC, updated_at DESC
    LIMIT $2
  `, [groupId, limit, taxonomyCategoryIds(taxonomy)]);
  return enqueueBookIndexJobs(groupId, ids, 'categorize', 210);
}

/**
 * Adds jobs for these books. The queue itself lives in Postgres now — the
 * guards that keep permanently broken files out of it are part of the same
 * statement that inserts, so two workers cannot both decide to add one.
 */
async function enqueueBookIndexJobs(groupId: string, bookIds: number[], type: string, priority: number): Promise<number> {
  return enqueueJobs(groupId, bookIds, type, priority);
}

export async function processBookIndexJobs(limit = 20): Promise<BookIndexJobResult> {
  await requeueStuckJobs();

  // Claimed and marked running in one statement, so a second worker on the
  // same database picks up different work rather than the same work.
  const jobs = await claimJobs(limit);

  const provider = createEmbeddingProvider();
  const embeddingEnabled = isEmbeddingProviderEnabled();
  let completed = 0;
  let failed = 0;
  let disabled = false;

  const embeddingJobs: IndexJob[] = [];
  const otherJobs: IndexJob[] = [];
  for (const job of jobs) {
    if (job.type === 'embedding') embeddingJobs.push(job);
    else otherJobs.push(job);
  }

  if (embeddingJobs.length > 0 && !embeddingEnabled) {
    disabled = true;
    for (const job of embeddingJobs) {
      await deferJob(job.id, 'Embedding provider disabled', 60 * 60 * 1000);
    }
  } else if (embeddingJobs.length > 0) {
    const batchSize = Math.max(1, provider.maxBatchSize ?? 1);
    for (let offset = 0; offset < embeddingJobs.length; offset += batchSize) {
      const slice = embeddingJobs.slice(offset, offset + batchSize);
      const result = await processEmbeddingJobBatch(provider, slice);
      completed += result.completed;
      failed += result.failed;
    }
  }

  const captionJobs = otherJobs.filter(job => job.type === 'caption-sync');
  const extractTextJobs = otherJobs.filter(job => job.type === 'extract-text');
  const extractMetadataJobs = otherJobs.filter(job => job.type === 'extract-metadata');
  const aiMetadataJobs = otherJobs.filter(job => job.type === 'ai-metadata');
  const categorizeJobs = otherJobs.filter(job => job.type === 'categorize');
  const coverJobs = otherJobs.filter(job => job.type === 'cover');
  const handledTypes = new Set(['extract-text', 'extract-metadata', 'ai-metadata', 'categorize', 'cover', 'caption-sync']);
  const remainingJobs = otherJobs.filter(job => !handledTypes.has(job.type));

  if (coverJobs.length > 0) {
    const result = await processConcurrentJobs(
      coverJobs,
      parsePositiveInt(process.env['BOOK_COVER_CONCURRENCY'], 4),
      job => processCoverJob(job.groupId, job.bookId),
    );
    completed += result.completed;
    failed += result.failed;
  }

  if (captionJobs.length > 0) {
    const result = await processCaptionJobs(captionJobs);
    completed += result.completed;
    failed += result.failed;
  }

  if (extractTextJobs.length > 0) {
    const result = await processConcurrentJobs(
      extractTextJobs,
      parsePositiveInt(process.env['BOOK_EXTRACT_TEXT_CONCURRENCY'], 4),
      job => processExtractTextJob(job.groupId, job.bookId),
    );
    completed += result.completed;
    failed += result.failed;
  }

  if (extractMetadataJobs.length > 0) {
    const result = await processConcurrentJobs(
      extractMetadataJobs,
      parsePositiveInt(process.env['BOOK_EXTRACT_METADATA_CONCURRENCY'], 2),
      job => processExtractMetadataJob(job.groupId, job.bookId),
    );
    completed += result.completed;
    failed += result.failed;
  }

  if (aiMetadataJobs.length > 0) {
    if (!isAiMetadataProviderEnabled()) {
      disabled = true;
      for (const job of aiMetadataJobs) await deferJob(job.id, 'OPENROUTER_API_KEY missing', 60 * 60 * 1000);
    } else {
      const result = await processConcurrentJobs(
        aiMetadataJobs,
        parsePositiveInt(process.env['BOOK_AI_METADATA_CONCURRENCY'], 2),
        job => processAiMetadataJob(job.groupId, job.bookId),
      );
      completed += result.completed;
      failed += result.failed;
    }
  }

  if (categorizeJobs.length > 0) {
    if (!isLlmProviderEnabled()) {
      disabled = true;
      for (const job of categorizeJobs) await deferJob(job.id, 'OPENROUTER_API_KEY missing', 60 * 60 * 1000);
    } else {
      const result = await processCategorizeJobs(categorizeJobs);
      completed += result.completed;
      failed += result.failed;
    }
  }

  for (const job of remainingJobs) {
    try {
      await markJobDone(job.id);
      completed += 1;
    } catch (error) {
      failed += 1;
      await markJobFailed(job, error);
    }
  }

  return { processed: jobs.length, completed, failed, disabled };
}

async function processEmbeddingJobBatch(
  provider: ReturnType<typeof createEmbeddingProvider>,
  jobs: IndexJob[],
): Promise<{ completed: number; failed: number }> {

  const toEmbed: Array<{ jobId: number; groupId: string; bookId: number; input: EmbeddingRequest; nextHash: string }> = [];
  const skipDone: number[] = [];

  for (const job of jobs) {
    const built = await buildEmbeddingInput(job.groupId, job.bookId);
    if (!built) {
      skipDone.push(job.id);
      continue;
    }
    const nextHash = contentHash(buildEmbeddingContent(built.input));
    if (built.embeddingHash === nextHash) {
      skipDone.push(job.id);
      continue;
    }
    toEmbed.push({ jobId: job.id, groupId: job.groupId, bookId: job.bookId, input: built.input, nextHash });
  }

  let completed = 0;
  let failed = 0;

  // Nothing to embed for these — an empty book, or content that has not
  // changed since the last vector was made.
  if (skipDone.length > 0) {
    for (const jobId of skipDone) await markJobDone(jobId);
    completed += skipDone.length;
  }

  if (toEmbed.length === 0) {
    return { completed, failed };
  }

  try {
    const vectors = await provider.createEmbeddings(toEmbed.map(item => item.input));
    const ts = Date.now();
    for (let i = 0; i < toEmbed.length; i++) {
      const item = toEmbed[i];
      if (item === undefined) continue;
      const result = vectors[i];
      if (!result) {
        failed += 1;
        await markJobFailed({ id: item.jobId, attempts: jobs.find(j => j.id === item.jobId)?.attempts ?? 0 }, new Error('Embedding provider returned no vector'));
        continue;
      }
      // Stored one at a time on purpose: a vector the store rejects — a model
      // that answered in the wrong width, say — should cost its own job and
      // not the other sixty-three in the batch.
      try {
        await upsertEmbedding({
          groupId: item.groupId,
          bookId: item.bookId,
          model: result.model,
          contentHash: result.contentHash,
          vector: result.vector,
        });
        await markBookEmbedded(item.groupId, item.bookId, result.model, result.dimensions, result.contentHash);
        await markJobDone(item.jobId);
        completed += 1;
      } catch (error) {
        failed += 1;
        await markJobFailed({ id: item.jobId, attempts: jobs.find(j => j.id === item.jobId)?.attempts ?? 0 }, error);
      }
    }
  } catch (error) {
    for (const item of toEmbed) {
      failed += 1;
      const job = jobs.find(j => j.id === item.jobId);
      await markJobFailed({ id: item.jobId, attempts: job?.attempts ?? 0 }, error);
    }
  }

  return { completed, failed };
}

/**
 * Editing a message is a write to someone else's service, and Telegram answers
 * a burst of them with FLOOD_WAIT — which pauses every other request this
 * process makes, including the ones a person is waiting on. So captions go out
 * one at a time on a fixed drip, and the rate is a setting rather than a
 * constant because the safe value depends on the account.
 */
const CAPTION_SYNC_PER_MINUTE = parsePositiveInt(process.env['BOOK_CAPTION_SYNC_PER_MINUTE'], 20);

/**
 * A library assembled by transferring files from another account holds nothing
 * this one may edit, and every attempt still costs a read to find that out. So
 * the sync gives up on a group after this many books in a row turn out to
 * belong to someone else — files uploaded through the app later are ours and
 * will start the counter over.
 */
const CAPTION_FOREIGN_STREAK_LIMIT = 50;
const captionForeignStreak = new Map<string, number>();

/** Kept in the database rather than in memory: a conclusion that took fifty
 *  reads to reach should not be forgotten by the next deploy. */
function captionPausedKey(groupId: string): string {
  return `caption_sync_paused:${groupId}`;
}

export function isCaptionSyncPaused(groupId: string): boolean {
  return getBookSearchFlag(captionPausedKey(groupId));
}

/** The Captions button means "try again", whatever the streak concluded. */
export function resumeCaptionSync(groupId: string): void {
  setBookSearchFlag(captionPausedKey(groupId), false);
  captionForeignStreak.delete(groupId);
}

async function noteCaptionOutcome(groupId: string, result: { edited: number; foreign: number }): Promise<void> {
  if (result.edited > 0) {
    captionForeignStreak.delete(groupId);
    return;
  }
  if (result.foreign === 0) return;

  const streak = (captionForeignStreak.get(groupId) ?? 0) + 1;
  captionForeignStreak.set(groupId, streak);
  if (streak < CAPTION_FOREIGN_STREAK_LIMIT || isCaptionSyncPaused(groupId)) return;

  setBookSearchFlag(captionPausedKey(groupId), true);
  const dropped = await deletePendingJobsForGroup('caption-sync', groupId);
  logger.info('Caption sync paused: this account owns none of these messages', { groupId, streak, dropped });
}

async function processCaptionJobs(jobs: IndexJob[]): Promise<{ completed: number; failed: number }> {
  const gapMs = Math.ceil(60_000 / Math.max(1, CAPTION_SYNC_PER_MINUTE));
  let completed = 0;
  let failed = 0;
  let edited = 0;
  let foreign = 0;

  for (const job of jobs) {
    const startedAt = Date.now();
    try {
      const result = await processCaptionJob(job.groupId, job.bookId);
      edited += result.edited;
      foreign += result.foreign;
      if (result.groupId) await noteCaptionOutcome(result.groupId, result);
      await markJobDone(job.id);
      completed += 1;
    } catch (error) {
      failed += 1;
      await markJobFailed(job, error);
    }
    const remaining = gapMs - (Date.now() - startedAt);
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
  }

  logger.info('Caption sync batch', { jobs: jobs.length, edited, foreign, failed });
  return { completed, failed };
}

async function processCaptionJob(groupId: string, bookId: number): Promise<{ edited: number; foreign: number; groupId?: string }> {
  const row = await getBook(groupId, bookId);
  if (!row) return { edited: 0, foreign: 0 };
  if (isCaptionSyncPaused(row.group_id)) return { edited: 0, foreign: 0 };

  const chunkIds = parseNumberArray(row.chunk_ids_json);
  // A chunked upload carries its metadata on every part, because a rebuild
  // reassembles the file from whichever parts it finds.
  const messageIds = row.is_chunked === 1 && chunkIds.length > 0 ? chunkIds : [row.id];

  const result = await syncBookCaption(row.group_id, messageIds, {
    author: row.author ?? '',
    year: row.year ?? '',
    description: row.description ?? '',
    // Имя тоже: Metadata мог переименовать книгу по названию из файла, а
    // rebuild собирает индекс из подписей и вернул бы `156686.epub`.
    filename: row.filename ?? '',
  });
  return { ...result, groupId: row.group_id };
}

/** Книг в одном запросе к модели: на 80 тысячах файлов запрос на книгу стоит
 *  в двадцать раз дороже, а точность от этого не растёт. */
const CATEGORIZE_BATCH_SIZE = parsePositiveInt(process.env['BOOK_CATEGORIZE_BATCH'], 20);

/**
 * Раскладка книг по рубрикатору.
 *
 * Задачи приходят по одной на книгу — так их видно в очереди и по отдельности
 * пересчитывает счётчик, — но к модели уходят пачками: рубрикатор в запросе
 * длиннее самих книг, и платить за него двадцать раз вместо одного не за что.
 */
async function processCategorizeJobs(jobs: IndexJob[]): Promise<{ completed: number; failed: number }> {
  let completed = 0;
  let failed = 0;

  // Рубрикатор у каждой группы свой, и запись категории идёт по группе.
  const byGroup = new Map<string, IndexJob[]>();
  for (const job of jobs) {
    const bucket = byGroup.get(job.groupId) ?? [];
    bucket.push(job);
    byGroup.set(job.groupId, bucket);
  }

  for (const [groupId, groupJobs] of byGroup) {
    const taxonomy = getCategoryTaxonomy(groupId);
    if (!taxonomy) {
      // Рубрикатор могли пересобрать или удалить уже после постановки задач:
      // выбирать не из чего, но и ошибкой книги это не делает.
      for (const job of groupJobs) await deferJob(job.id, 'Category taxonomy is not built', 60 * 60 * 1000);
      continue;
    }
    for (let offset = 0; offset < groupJobs.length; offset += CATEGORIZE_BATCH_SIZE) {
      const result = await processCategorizeBatch(groupId, taxonomy, groupJobs.slice(offset, offset + CATEGORIZE_BATCH_SIZE));
      completed += result.completed;
      failed += result.failed;
    }
  }
  return { completed, failed };
}

async function processCategorizeBatch(
  groupId: string,
  taxonomy: CategoryTaxonomy,
  jobs: IndexJob[],
): Promise<{ completed: number; failed: number }> {
  const rows = await getBooksByIds(groupId, jobs.map(job => job.bookId));
  const inputs: CategorizeBookInput[] = rows.map(row => ({
    id: Number(row.id),
    filename: row.filename ?? '',
    author: row.author ?? '',
    tags: parseTags(row.tags_json),
    // Описание точнее, но есть у немногих; иначе — первые страницы.
    snippet: (row.description ?? '') || (row.extracted_text ?? ''),
  }));

  let completed = 0;
  // Книга могла быть удалена между постановкой задачи и её разбором.
  const known = new Set(inputs.map(input => input.id));
  const live = jobs.filter(job => known.has(job.bookId));
  for (const job of jobs) {
    if (known.has(job.bookId)) continue;
    await markJobDone(job.id);
    completed += 1;
  }
  if (inputs.length === 0) return { completed, failed: 0 };

  let assignments: Map<number, string>;
  try {
    assignments = await classifyBooksIntoCategories(taxonomy, inputs);
  } catch (error) {
    let failed = 0;
    for (const job of live) {
      failed += 1;
      await markJobFailed(job, error);
    }
    return { completed, failed };
  }

  // Одним UPDATE на категорию: пачка из двадцати книг попадает в несколько
  // рубрик, а не в двадцать.
  const byCategory = new Map<string, number[]>();
  for (const [bookId, category] of assignments) {
    const bucket = byCategory.get(category) ?? [];
    bucket.push(bookId);
    byCategory.set(category, bucket);
  }
  for (const [category, ids] of byCategory) {
    await updateFileMetadata(groupId, ids, { category });
  }
  if (byCategory.size > 0) {
    invalidateDiskIndexCache(groupId);
    queueIndexBackup(groupId);
  }

  for (const job of live) {
    await markJobDone(job.id);
    completed += 1;
  }
  // Категория не входит ни в полнотекстовый индекс, ни в metadata_score, так
  // что переписывать поисковые документы после раскладки нечего.
  logger.info('Categorize batch', { groupId, books: inputs.length, assigned: assignments.size, categories: byCategory.size });
  return { completed, failed: 0 };
}

async function processConcurrentJobs(
  jobs: IndexJob[],
  concurrencyLimit: number,
  handler: (job: IndexJob) => Promise<void>,
): Promise<{ completed: number; failed: number }> {
  if (jobs.length === 0) return { completed: 0, failed: 0 };
  const concurrency = Math.max(1, Math.min(jobs.length, concurrencyLimit));
  let cursor = 0;
  let completed = 0;
  let failed = 0;

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor];
      cursor += 1;
      if (job === undefined) return;
      // Stamp when this job actually starts, not when the batch did: the stuck-job
      // sweep reads updated_at, and a long batch must not look abandoned.
      await touchJob(job.id);
      try {
        await handler(job);
        await markJobDone(job.id);
        completed += 1;
      } catch (error) {
        failed += 1;
        await markJobFailed(job, error);
      }
    }
  });
  await Promise.all(workers);
  return { completed, failed };
}


async function buildEmbeddingInput(groupId: string, bookId: number): Promise<{
  input: {
    id: number;
    title: string;
    author: string;
    year: string;
    category: string;
    tags: string[];
    description: string;
    path: string;
    extractedText: string;
  };
  embeddingHash: string;
} | null> {
  const row = await getBook(groupId, bookId);
  if (!row) return null;
  return {
    input: {
      id: row.id,
      title: row.title ?? '',
      author: row.author ?? '',
      year: row.year ?? '',
      category: row.category ?? '',
      tags: parseTags(row.tags_json),
      description: row.description ?? '',
      path: row.path ?? '',
      extractedText: (row.extracted_text ?? '').slice(0, 4000),
    },
    embeddingHash: row.embedding_hash ?? '',
  };
}

async function processExtractTextJob(groupId: string, bookId: number): Promise<void> {
  const row = await getBook(groupId, bookId);
  if (!row) return;

  const chunkIds = parseNumberArray(row.chunk_ids_json);
  // Every part, not just the first: a chunked upload is one logical file, and
  // an EPUB read from its opening chunk alone has no index to parse.
  const messageIds = row.is_chunked === 1 && chunkIds.length > 0 ? chunkIds : [row.id];
  const extension = getBookExtension(row.filename ?? '');
  const firstPages = await extractBookText(row.group_id, messageIds, extension);
  await updateBookExtractedText(row.group_id, Number(row.id), firstPages);
}

async function processCoverJob(groupId: string, bookId: number): Promise<void> {
  const row = await getBook(groupId, bookId);
  if (!row) return;

  const extension = getBookExtension(row.filename ?? '');
  if (!canHaveCover(extension)) return;

  // Keyed by the book id the page links to, so the route reads exactly what
  // this writes.
  const key = coverCacheKey(row.group_id, row.id);
  if (hasCachedCover(key)) return;

  const chunkIds = parseNumberArray(row.chunk_ids_json);
  const targetIds = row.is_chunked === 1 && chunkIds.length > 0 ? chunkIds : [row.id];
  await withCoverCache(key, () => loadBookCover(row.group_id, targetIds, extension, row.size));
}

async function processExtractMetadataJob(groupId: string, bookId: number): Promise<void> {
  const row = await getBook(groupId, bookId);
  if (!row) return;
  const extension = getBookExtension(row.filename ?? '');
  if (extension !== 'epub' && extension !== 'pdf' && extension !== 'fb2') return;
  const chunkIds = parseNumberArray(row.chunk_ids_json);
  // Every part of a chunked upload, the same as text extraction: the index of
  // an EPUB or a PDF lives at the end, which is in the last part.
  const messageIds = row.is_chunked === 1 && chunkIds.length > 0 ? chunkIds : [row.id];
  const startedAt = Date.now();
  const metadata = await extractBookMetadata(row.group_id, messageIds, extension);
  // Only the outliers: a book that takes half a minute is worth a line, the
  // ordinary ten-second ones would bury the log.
  const elapsedMs = Date.now() - startedAt;
  if (elapsedMs >= SLOW_METADATA_JOB_MS) {
    logger.info('Slow metadata job', { bookId, extension, parts: messageIds.length, ms: elapsedMs, fields: Object.keys(metadata).length });
  }
  if (Object.keys(metadata).length === 0) return;
  const result = await applyPartialBookMetadata({
    groupId: row.group_id,
    bookId: Number(row.id),
    fields: metadata,
    fillEmptyOnly: true,
  });
  const renamed = await applyExtractedTitleToFilename(row, metadata.title ?? '');
  if (result.updated || renamed) await queueBookIndexJobs(row.group_id, Number(row.id), ['embedding']);
}

/**
 * Название из файла становится и отображаемым именем.
 *
 * В списке книг видно имя файла, а не заголовок из поискового индекса, поэтому
 * `156686.epub` так и оставался `156686.epub`, хотя внутри уже прочитано «100
 * величайших открытий мира». Меняется только имя, которое о книге ничего не
 * говорит — решает это `proposeBookDisplayName`.
 */
async function applyExtractedTitleToFilename(row: BookRow, extractedTitle: string): Promise<boolean> {
  const proposal = proposeBookDisplayName(row.filename ?? '', extractedTitle);
  if (!proposal) return false;

  const bookId = Number(row.id);
  // Имя файла живёт в библиотечном индексе, и он же чинит чанки: у составной
  // загрузки имя лежит на строке-владельце, а не на кусках.
  await updateFileMetadata(row.group_id, [bookId], { filename: proposal.filename });
  invalidateDiskIndexCache(row.group_id);
  queueIndexBackup(row.group_id);

  // Заголовок в поиске выводится из имени файла, а его посчитали до
  // переименования — поэтому он записывается явно, поверх старого.
  await applyPartialBookMetadata({
    groupId: row.group_id,
    bookId,
    fields: { title: proposal.title },
    fillEmptyOnly: false,
  });
  logger.info('Book renamed from file metadata', { bookId, from: row.filename, to: proposal.filename });
  return true;
}

async function processAiMetadataJob(groupId: string, bookId: number): Promise<void> {
  const row = await getBook(groupId, bookId);
  if (!row) return;
  const enrichment = await enrichBookMetadata({
    title: row.title ?? '',
    author: row.author ?? '',
    year: row.year ?? '',
    description: row.description ?? '',
    category: row.category ?? '',
    path: row.path ?? '',
    extractedText: row.extracted_text ?? '',
    tags: parseTags(row.tags_json),
  });
  if (!enrichment) return;
  const result = await applyPartialBookMetadata({
    groupId: row.group_id,
    bookId,
    fields: enrichment,
    fillEmptyOnly: true,
  });
  if (result.updated) await queueBookIndexJobs(row.group_id, bookId, ['embedding']);
}

function isBookRow(row: DiskBookRow): boolean {
  if (row.mime_type !== null && row.mime_type !== '' && BOOK_MIME_TYPES.includes(row.mime_type)) return true;
  const ext = row.name.split('.').pop()?.toLowerCase();
  return ext !== undefined && BOOK_EXTENSIONS.includes(ext);
}

function rowToBookSearchDocument(row: DiskBookRow): BookSearchDocument {
  const filename = cleanString(row.name, 500);
  const title = extractTitle(filename);
  const description = cleanString(row.description, 4000);
  const tags = parseTags(row.tags);
  const extractedText = '';
  return {
    id: row.id,
    groupId: row.group_id,
    filename,
    title,
    author: cleanString(row.author, 240),
    year: cleanString(row.year, 40),
    language: '',
    path: cleanString(row.path, 600) || '/',
    size: Number(row.size) || 0,
    mimeType: cleanString(row.mime_type, 160) || 'application/octet-stream',
    category: cleanString(row.category, 160),
    description,
    tags,
    coverUrl: cleanString(row.cover_url, 1000),
    isChunked: Boolean(row.is_chunked),
    chunkIds: parseNumberArray(row.chunk_ids),
    extractedText,
    metadataScore: calculateMetadataScore({ filename, title, author: row.author, year: row.year, description, tags, extractedText }),
    contentScore: extractedText ? 0.2 : 0,
    deletedAt: row.deleted_at,
  };
}

function cleanString(value: unknown, maxLength: number): string {
  if (typeof value === 'string') return value.trim().slice(0, maxLength);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function extractTitle(filename: string): string {
  const withoutExt = filename.replace(/\.[^.]+$/, '');
  return withoutExt
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+-\s+[^-]{1,120}$/u, match => match)
    .trim();
}

function parseTags(value: unknown): string[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) return parsed.map(tag => cleanString(tag, 80)).filter(Boolean).slice(0, 24);
  } catch {}
  return value.split(',').map(tag => tag.trim()).filter(Boolean).slice(0, 24);
}

function parseNumberArray(value: unknown): number[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) return parsed.map(Number).filter(Number.isFinite);
  } catch {}
  return [];
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(64, Math.floor(parsed));
}

function calculateMetadataScore(input: {
  filename: string;
  title: string;
  author: unknown;
  year: unknown;
  description: string;
  tags: string[];
  extractedText: string;
}): number {
  let score = 0;
  if (input.filename) score += 0.1;
  if (input.title) score += 0.2;
  if (cleanString(input.author, 240)) score += 0.2;
  if (input.description) score += 0.25;
  if (input.tags.length > 0) score += 0.15;
  if (cleanString(input.year, 40)) score += 0.05;
  if (input.extractedText) score += 0.2;
  return Math.min(1, score);
}
