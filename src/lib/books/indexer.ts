import { getDb } from '@/lib/diskIndex/db';
import { buildEmbeddingContent, contentHash, createEmbeddingProvider, getEmbeddingProviderConfig, isEmbeddingProviderEnabled, type EmbeddingRequest } from './embeddingProvider';
import { MAX_STRUCTURED_SAMPLE_BYTES, downloadBookSample, extractBookSampleText, getBookExtension } from './textExtractor';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES } from './types';
import {
  applyPartialBookMetadata,
  getBookSearchDb,
  markBookSearchItemsDeleted,
  markMissingBooksDeleted,
  recordBookSearchRebuild,
  type BookSearchDocument,
  upsertBookSearchDocuments,
  upsertBookEmbedding,
  updateBookExtractedText,
} from './searchDb';
import { extractFileMetadata } from './metadataExtractor';
import { enrichBookMetadata, isAiMetadataProviderEnabled } from './aiMetadataProvider';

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

export function syncBookSearchIndex(groupId: string): BookIndexSyncResult {
  const database = getDb();
  const rows = database.prepare(`
    SELECT id, group_id, name, path, size, mime_type, description, author, year, cover_url,
           category, is_chunked, chunk_ids, tags, deleted_at
    FROM items
    WHERE group_id = ?
      AND type = 'file'
      AND deleted_at IS NULL
    ORDER BY id
  `).all(groupId) as DiskBookRow[];

  const books = rows.filter(isBookRow).map(rowToBookSearchDocument);
  upsertBookSearchDocuments(books);
  const deleted = markMissingBooksDeleted(groupId, books.map(book => book.id));
  recordBookSearchRebuild(groupId);
  return { indexed: books.length, deleted };
}

export function syncBookSearchIndexForIds(groupId: string, ids: number[]): BookIndexSyncResult {
  const uniqueIds = [...new Set(ids.filter(Number.isFinite))];
  if (uniqueIds.length === 0) return { indexed: 0, deleted: 0 };

  const database = getDb();
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const rows = database.prepare(`
    SELECT id, group_id, name, path, size, mime_type, description, author, year, cover_url,
           category, is_chunked, chunk_ids, tags, deleted_at
    FROM items
    WHERE group_id = ?
      AND id IN (${placeholders})
      AND type = 'file'
      AND deleted_at IS NULL
    ORDER BY id
  `).all(groupId, ...uniqueIds) as DiskBookRow[];

  const books = rows.filter(isBookRow).map(rowToBookSearchDocument);
  upsertBookSearchDocuments(books);
  const indexedIds = new Set(books.map(book => book.id));
  const deleted = markBookSearchItemsDeleted(groupId, uniqueIds.filter(id => !indexedIds.has(id)));
  return { indexed: books.length, deleted };
}

export function removeBookSearchIndexItems(groupId: string, ids: number[]): number {
  return markBookSearchItemsDeleted(groupId, [...new Set(ids.filter(Number.isFinite))]);
}

export function queueBookIndexJobs(bookId: number, types: string[] = ['fts-refresh', 'embedding']): void {
  const database = getBookSearchDb();
  const now = Date.now();
  const insert = database.prepare(`
    INSERT INTO book_index_jobs (book_id, type, status, attempts, priority, created_at, updated_at, run_after)
    VALUES (?, ?, 'pending', 0, 100, ?, ?, 0)
  `);
  database.transaction((jobTypes: string[]) => {
    for (const type of jobTypes) insert.run(bookId, type, now, now);
  })(types);
}

export function enqueueMissingEmbeddingJobs(groupId: string, limit = 1000): number {
  const embeddingConfig = getEmbeddingProviderConfig();
  if (!embeddingConfig.enabled) return 0;
  const database = getBookSearchDb();
  const modelClause = embeddingConfig.dimensions == null
    ? `AND (embedding_model IS NULL OR embedding_model = '' OR embedding_model != @model)`
    : `AND (
        embedding_model IS NULL
        OR embedding_model = ''
        OR embedding_model != @model
        OR embedding_dimensions IS NULL
        OR embedding_dimensions != @dimensions
      )`;
  const rows = database.prepare(`
    SELECT id
    FROM books
    WHERE group_id = @groupId
      AND deleted_at IS NULL
      ${modelClause}
    ORDER BY metadata_score DESC, updated_at DESC
    LIMIT @limit
  `).all({
    groupId,
    model: embeddingConfig.model,
    dimensions: embeddingConfig.dimensions,
    limit,
  }) as Array<{ id: number }>;
  const now = Date.now();
  const insert = database.prepare(`
    INSERT INTO book_index_jobs (book_id, type, status, attempts, priority, created_at, updated_at, run_after)
    SELECT ?, 'embedding', 'pending', 0, 120, ?, ?, 0
    WHERE NOT EXISTS (
      SELECT 1 FROM book_index_jobs
      WHERE book_id = ?
        AND type = 'embedding'
        AND status IN ('pending', 'running')
    )
  `);
  let queued = 0;
  database.transaction((bookIds: number[]) => {
    for (const bookId of bookIds) queued += insert.run(bookId, now, now, bookId).changes;
  })(rows.map(row => row.id));
  return queued;
}

export function enqueueMissingExtractTextJobs(groupId: string, limit = 200): number {
  const database = getBookSearchDb();
  const rows = database.prepare(`
    SELECT b.id
    FROM books b
    LEFT JOIN book_extracted_text et ON et.book_id = b.id
    WHERE b.group_id = ?
      AND b.deleted_at IS NULL
      AND (et.first_pages IS NULL OR et.first_pages = '')
    ORDER BY b.metadata_score DESC, b.updated_at DESC
    LIMIT ?
  `).all(groupId, limit) as Array<{ id: number }>;
  const now = Date.now();
  const insert = database.prepare(`
    INSERT INTO book_index_jobs (book_id, type, status, attempts, priority, created_at, updated_at, run_after)
    SELECT ?, 'extract-text', 'pending', 0, 160, ?, ?, 0
    WHERE NOT EXISTS (
      SELECT 1 FROM book_index_jobs
      WHERE book_id = ?
        AND type = 'extract-text'
        AND status IN ('pending', 'running')
    )
  `);
  let queued = 0;
  database.transaction((bookIds: number[]) => {
    for (const bookId of bookIds) queued += insert.run(bookId, now, now, bookId).changes;
  })(rows.map(row => row.id));
  return queued;
}

export function enqueueMissingMetadataJobs(groupId: string, limit = 500): number {
  const database = getBookSearchDb();
  const rows = database.prepare(`
    SELECT id
    FROM books
    WHERE group_id = ?
      AND deleted_at IS NULL
      AND (
        author IS NULL OR author = ''
        OR description IS NULL OR description = ''
        OR year IS NULL OR year = ''
      )
    ORDER BY metadata_score ASC, updated_at DESC
    LIMIT ?
  `).all(groupId, limit) as Array<{ id: number }>;
  const now = Date.now();
  const insert = database.prepare(`
    INSERT INTO book_index_jobs (book_id, type, status, attempts, priority, created_at, updated_at, run_after)
    SELECT ?, 'extract-metadata', 'pending', 0, 150, ?, ?, 0
    WHERE NOT EXISTS (
      SELECT 1 FROM book_index_jobs
      WHERE book_id = ?
        AND type = 'extract-metadata'
        AND status IN ('pending', 'running')
    )
  `);
  let queued = 0;
  database.transaction((bookIds: number[]) => {
    for (const bookId of bookIds) queued += insert.run(bookId, now, now, bookId).changes;
  })(rows.map(row => row.id));
  return queued;
}

export function enqueueAiMetadataJobs(groupId: string, limit = 500): number {
  const database = getBookSearchDb();
  const rows = database.prepare(`
    SELECT b.id
    FROM books b
    LEFT JOIN book_extracted_text et ON et.book_id = b.id
    WHERE b.group_id = ?
      AND b.deleted_at IS NULL
      AND (
        (b.description IS NULL OR b.description = '')
        OR (b.tags_json IS NULL OR b.tags_json = '' OR b.tags_json = '[]')
      )
      AND (
        (b.title IS NOT NULL AND b.title != '')
        OR (et.first_pages IS NOT NULL AND et.first_pages != '')
      )
    ORDER BY b.metadata_score ASC, b.updated_at DESC
    LIMIT ?
  `).all(groupId, limit) as Array<{ id: number }>;
  const now = Date.now();
  const insert = database.prepare(`
    INSERT INTO book_index_jobs (book_id, type, status, attempts, priority, created_at, updated_at, run_after)
    SELECT ?, 'ai-metadata', 'pending', 0, 200, ?, ?, 0
    WHERE NOT EXISTS (
      SELECT 1 FROM book_index_jobs
      WHERE book_id = ?
        AND type = 'ai-metadata'
        AND status IN ('pending', 'running')
    )
  `);
  let queued = 0;
  database.transaction((bookIds: number[]) => {
    for (const bookId of bookIds) queued += insert.run(bookId, now, now, bookId).changes;
  })(rows.map(row => row.id));
  return queued;
}

export function cancelPendingJobsByType(type: string): number {
  const database = getBookSearchDb();
  const result = database.prepare(`DELETE FROM book_index_jobs WHERE type = ? AND status = 'pending'`).run(type);
  return result.changes;
}

const STUCK_JOB_TIMEOUT_MS = 5 * 60 * 1000;

export async function processBookIndexJobs(limit = 20): Promise<BookIndexJobResult> {
  const database = getBookSearchDb();
  const now = Date.now();

  // Reset jobs stuck in 'running' state (e.g. from a crashed/restarted worker)
  database.prepare(`
    UPDATE book_index_jobs
    SET status = 'pending', run_after = 0
    WHERE status = 'running'
      AND updated_at < ?
  `).run(now - STUCK_JOB_TIMEOUT_MS);

  const jobs = database.prepare(`
    SELECT id, book_id, type, attempts
    FROM book_index_jobs
    WHERE status = 'pending'
      AND run_after <= ?
    ORDER BY priority ASC, created_at ASC
    LIMIT ?
  `).all(now, limit) as Array<{ id: number; book_id: number; type: string; attempts: number }>;

  const provider = createEmbeddingProvider();
  const embeddingEnabled = isEmbeddingProviderEnabled();
  let completed = 0;
  let failed = 0;
  let disabled = false;

  const embeddingJobs: typeof jobs = [];
  const otherJobs: typeof jobs = [];
  for (const job of jobs) {
    if (job.type === 'embedding') embeddingJobs.push(job);
    else otherJobs.push(job);
  }

  if (embeddingJobs.length > 0 && !embeddingEnabled) {
    disabled = true;
    const stmt = database.prepare(`
      UPDATE book_index_jobs
      SET error = 'Embedding provider disabled', updated_at = ?, run_after = ?
      WHERE id = ?
    `);
    const updateAt = Date.now();
    for (const job of embeddingJobs) {
      stmt.run(updateAt, updateAt + 60 * 60 * 1000, job.id);
    }
  } else if (embeddingJobs.length > 0) {
    const batchSize = Math.max(1, provider.maxBatchSize || 1);
    for (let offset = 0; offset < embeddingJobs.length; offset += batchSize) {
      const slice = embeddingJobs.slice(offset, offset + batchSize);
      const result = await processEmbeddingJobBatch(provider, slice);
      completed += result.completed;
      failed += result.failed;
    }
  }

  for (const job of otherJobs) {
    database.prepare(`UPDATE book_index_jobs SET status = 'running', updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
  }

  const extractTextJobs = otherJobs.filter(job => job.type === 'extract-text');
  const extractMetadataJobs = otherJobs.filter(job => job.type === 'extract-metadata');
  const aiMetadataJobs = otherJobs.filter(job => job.type === 'ai-metadata');
  const remainingJobs = otherJobs.filter(job => job.type !== 'extract-text' && job.type !== 'extract-metadata' && job.type !== 'ai-metadata');

  if (extractTextJobs.length > 0) {
    const concurrency = Math.max(1, Math.min(extractTextJobs.length, parsePositiveInt(process.env['BOOK_EXTRACT_TEXT_CONCURRENCY'], 4)));
    let cursor = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= extractTextJobs.length) return;
        const job = extractTextJobs[index]!;
        try {
          await processExtractTextJob(job.book_id);
          database.prepare(`UPDATE book_index_jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
          completed += 1;
        } catch (error) {
          failed += 1;
          markJobFailed(database, job, error);
        }
      }
    });
    await Promise.all(workers);
  }

  if (extractMetadataJobs.length > 0) {
    const concurrency = Math.max(1, Math.min(extractMetadataJobs.length, parsePositiveInt(process.env['BOOK_EXTRACT_METADATA_CONCURRENCY'], 2)));
    let cursor = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= extractMetadataJobs.length) return;
        const job = extractMetadataJobs[index]!;
        try {
          await processExtractMetadataJob(job.book_id);
          database.prepare(`UPDATE book_index_jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
          completed += 1;
        } catch (error) {
          failed += 1;
          markJobFailed(database, job, error);
        }
      }
    });
    await Promise.all(workers);
  }

  if (aiMetadataJobs.length > 0) {
    if (!isAiMetadataProviderEnabled()) {
      disabled = true;
      const stmt = database.prepare(`UPDATE book_index_jobs SET error = 'DEEPSEEK_API_KEY missing', updated_at = ?, run_after = ? WHERE id = ?`);
      const updateAt = Date.now();
      for (const job of aiMetadataJobs) stmt.run(updateAt, updateAt + 60 * 60 * 1000, job.id);
    } else {
      const concurrency = Math.max(1, Math.min(aiMetadataJobs.length, parsePositiveInt(process.env['BOOK_AI_METADATA_CONCURRENCY'], 2)));
      let cursor = 0;
      const workers = Array.from({ length: concurrency }, async () => {
        while (true) {
          const index = cursor++;
          if (index >= aiMetadataJobs.length) return;
          const job = aiMetadataJobs[index]!;
          try {
            await processAiMetadataJob(job.book_id);
            database.prepare(`UPDATE book_index_jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
            completed += 1;
          } catch (error) {
            failed += 1;
            markJobFailed(database, job, error);
          }
        }
      });
      await Promise.all(workers);
    }
  }

  for (const job of remainingJobs) {
    try {
      database.prepare(`UPDATE book_index_jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
      completed += 1;
    } catch (error) {
      failed += 1;
      markJobFailed(database, job, error);
    }
  }

  return { processed: jobs.length, completed, failed, disabled };
}

async function processEmbeddingJobBatch(
  provider: ReturnType<typeof createEmbeddingProvider>,
  jobs: Array<{ id: number; book_id: number; attempts: number }>,
): Promise<{ completed: number; failed: number }> {
  const database = getBookSearchDb();
  const startedAt = Date.now();
  const updateRunning = database.prepare(`UPDATE book_index_jobs SET status = 'running', updated_at = ? WHERE id = ?`);
  database.transaction((items: typeof jobs) => {
    for (const job of items) updateRunning.run(startedAt, job.id);
  })(jobs);

  const toEmbed: Array<{ jobId: number; bookId: number; input: EmbeddingRequest; nextHash: string }> = [];
  const skipDone: number[] = [];

  for (const job of jobs) {
    const built = buildEmbeddingInput(job.book_id);
    if (!built) {
      skipDone.push(job.id);
      continue;
    }
    const nextHash = contentHash(buildEmbeddingContent(built.input));
    if (built.embeddingHash === nextHash) {
      skipDone.push(job.id);
      continue;
    }
    toEmbed.push({ jobId: job.id, bookId: job.book_id, input: built.input, nextHash });
  }

  const markDone = database.prepare(`UPDATE book_index_jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?`);
  let completed = 0;
  let failed = 0;

  if (skipDone.length > 0) {
    const ts = Date.now();
    database.transaction((ids: number[]) => {
      for (const id of ids) markDone.run(ts, id);
    })(skipDone);
    completed += skipDone.length;
  }

  if (toEmbed.length === 0) {
    return { completed, failed };
  }

  try {
    const vectors = await provider.createEmbeddings(toEmbed.map(item => item.input));
    const ts = Date.now();
    for (let i = 0; i < toEmbed.length; i++) {
      const item = toEmbed[i]!;
      const result = vectors[i];
      if (!result) {
        failed += 1;
        markJobFailed(database, { id: item.jobId, attempts: jobs.find(j => j.id === item.jobId)?.attempts ?? 0 }, new Error('Embedding provider returned no vector'));
        continue;
      }
      upsertBookEmbedding(item.bookId, result.model, result.dimensions, result.vector, result.contentHash);
      markDone.run(ts, item.jobId);
      completed += 1;
    }
  } catch (error) {
    for (const item of toEmbed) {
      failed += 1;
      const job = jobs.find(j => j.id === item.jobId);
      markJobFailed(database, { id: item.jobId, attempts: job?.attempts ?? 0 }, error);
    }
  }

  return { completed, failed };
}

function markJobFailed(database: ReturnType<typeof getBookSearchDb>, job: { id: number; attempts: number }, error: unknown): void {
  const attempts = job.attempts + 1;
  const status = attempts >= 5 ? 'failed' : 'pending';
  const backoffMs = Math.min(60 * 60 * 1000, 2 ** attempts * 30 * 1000);
  database.prepare(`
    UPDATE book_index_jobs
    SET status = ?, attempts = ?, error = ?, updated_at = ?, run_after = ?
    WHERE id = ?
  `).run(
    status,
    attempts,
    error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000),
    Date.now(),
    Date.now() + backoffMs,
    job.id,
  );
}

function buildEmbeddingInput(bookId: number): {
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
} | null {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT b.id, b.title, b.author, b.year, b.category, b.tags_json, b.description, b.path,
           COALESCE(et.first_pages, '') AS extracted_text, b.embedding_hash
    FROM books b
    LEFT JOIN book_extracted_text et ON et.book_id = b.id
    WHERE b.id = ?
      AND b.deleted_at IS NULL
  `).get(bookId) as {
    id: number;
    title: string | null;
    author: string | null;
    year: string | null;
    category: string | null;
    tags_json: string | null;
    description: string | null;
    path: string | null;
    extracted_text: string | null;
    embedding_hash: string | null;
  } | undefined;
  if (!row) return null;
  return {
    input: {
      id: row.id,
      title: row.title || '',
      author: row.author || '',
      year: row.year || '',
      category: row.category || '',
      tags: parseTags(row.tags_json),
      description: row.description || '',
      path: row.path || '',
      extractedText: (row.extracted_text || '').slice(0, 4000),
    },
    embeddingHash: row.embedding_hash || '',
  };
}

async function processExtractTextJob(bookId: number): Promise<void> {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT id, group_id, filename, is_chunked, chunk_ids_json
    FROM books
    WHERE id = ?
      AND deleted_at IS NULL
  `).get(bookId) as {
    id: number;
    group_id: string;
    filename: string | null;
    is_chunked: number | null;
    chunk_ids_json: string | null;
  } | undefined;
  if (!row) return;

  const chunkIds = parseNumberArray(row.chunk_ids_json);
  const messageId = row.is_chunked && chunkIds[0] ? chunkIds[0] : row.id;
  const extension = getBookExtension(row.filename || '');
  const maxBytes = extension === 'pdf' || extension === 'djvu' || extension === 'djv' ? MAX_STRUCTURED_SAMPLE_BYTES : undefined;
  const sample = await downloadBookSample(row.group_id, messageId, maxBytes);
  const firstPages = await extractBookSampleText(sample, extension);
  updateBookExtractedText(row.id, firstPages);
}

async function processExtractMetadataJob(bookId: number): Promise<void> {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT id, group_id, filename, is_chunked, chunk_ids_json
    FROM books
    WHERE id = ?
      AND deleted_at IS NULL
  `).get(bookId) as {
    id: number;
    group_id: string;
    filename: string | null;
    is_chunked: number | null;
    chunk_ids_json: string | null;
  } | undefined;
  if (!row) return;
  const extension = getBookExtension(row.filename || '');
  if (extension !== 'epub' && extension !== 'pdf' && extension !== 'fb2') return;
  const chunkIds = parseNumberArray(row.chunk_ids_json);
  const messageId = row.is_chunked && chunkIds[0] ? chunkIds[0] : row.id;
  const sample = await downloadBookSample(row.group_id, messageId, extension === 'pdf' ? MAX_STRUCTURED_SAMPLE_BYTES : undefined);
  const metadata = await extractFileMetadata(sample, extension);
  if (Object.keys(metadata).length === 0) return;
  const result = applyPartialBookMetadata({ bookId: row.id, fields: metadata, fillEmptyOnly: true });
  if (result.updated) queueBookIndexJobs(row.id, ['embedding']);
}

async function processAiMetadataJob(bookId: number): Promise<void> {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT b.id, b.title, b.author, b.year, b.description, b.tags_json, b.category, b.path, COALESCE(et.first_pages, '') AS first_pages
    FROM books b
    LEFT JOIN book_extracted_text et ON et.book_id = b.id
    WHERE b.id = ?
      AND b.deleted_at IS NULL
  `).get(bookId) as any;
  if (!row) return;
  const enrichment = await enrichBookMetadata({
    title: String(row.title || ''),
    author: String(row.author || ''),
    year: String(row.year || ''),
    description: String(row.description || ''),
    category: String(row.category || ''),
    path: String(row.path || ''),
    extractedText: String(row.first_pages || ''),
    tags: parseTags(row.tags_json),
  });
  if (!enrichment) return;
  const result = applyPartialBookMetadata({ bookId, fields: enrichment, fillEmptyOnly: true });
  if (result.updated) queueBookIndexJobs(bookId, ['embedding']);
}

function isBookRow(row: DiskBookRow): boolean {
  if (row.mime_type && BOOK_MIME_TYPES.includes(row.mime_type)) return true;
  const ext = String(row.name || '').split('.').pop()?.toLowerCase();
  return Boolean(ext && BOOK_EXTENSIONS.includes(ext));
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
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(tag => cleanString(tag, 80)).filter(Boolean).slice(0, 24);
  } catch {}
  return value.split(',').map(tag => tag.trim()).filter(Boolean).slice(0, 24);
}

function parseNumberArray(value: unknown): number[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed = JSON.parse(value);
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
