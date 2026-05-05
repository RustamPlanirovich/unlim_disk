import { getDb } from '@/lib/diskIndex/db';
import { buildEmbeddingContent, contentHash, createEmbeddingProvider, getEmbeddingProviderConfig, isEmbeddingProviderEnabled } from './embeddingProvider';
import { MAX_STRUCTURED_SAMPLE_BYTES, downloadBookSample, extractBookSampleText, getBookExtension } from './textExtractor';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES } from './types';
import {
  getBookSearchDb,
  markBookSearchItemsDeleted,
  markMissingBooksDeleted,
  recordBookSearchRebuild,
  type BookSearchDocument,
  upsertBookSearchDocuments,
  upsertBookEmbedding,
  updateBookExtractedText,
} from './searchDb';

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

export async function processBookIndexJobs(limit = 20): Promise<BookIndexJobResult> {
  const database = getBookSearchDb();
  const now = Date.now();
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

  for (const job of jobs) {
    if (job.type === 'embedding' && !embeddingEnabled) {
      disabled = true;
      database.prepare(`
        UPDATE book_index_jobs
        SET error = 'Embedding provider disabled', updated_at = ?, run_after = ?
        WHERE id = ?
      `).run(Date.now(), Date.now() + 60 * 60 * 1000, job.id);
      continue;
    }

    database.prepare(`UPDATE book_index_jobs SET status = 'running', updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
    try {
      if (job.type === 'embedding') await processEmbeddingJob(provider, job.book_id);
      else if (job.type === 'extract-text') await processExtractTextJob(job.book_id);
      database.prepare(`UPDATE book_index_jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?`).run(Date.now(), job.id);
      completed += 1;
    } catch (error) {
      failed += 1;
      const attempts = job.attempts + 1;
      const status = attempts >= 5 ? 'failed' : 'pending';
      const backoffMs = Math.min(60 * 60 * 1000, 2 ** attempts * 30 * 1000);
      database.prepare(`
        UPDATE book_index_jobs
        SET status = ?, attempts = ?, error = ?, updated_at = ?, run_after = ?
        WHERE id = ?
      `).run(status, attempts, error instanceof Error ? error.message.slice(0, 1000) : String(error).slice(0, 1000), Date.now(), Date.now() + backoffMs, job.id);
    }
  }

  return { processed: jobs.length, completed, failed, disabled };
}

async function processEmbeddingJob(provider: ReturnType<typeof createEmbeddingProvider>, bookId: number): Promise<void> {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT id, title, author, year, category, tags_json, description, path, '' AS extracted_text, embedding_hash
    FROM books
    WHERE id = ?
      AND deleted_at IS NULL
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
  if (!row) return;

  const input = {
    id: row.id,
    title: row.title || '',
    author: row.author || '',
    year: row.year || '',
    category: row.category || '',
    tags: parseTags(row.tags_json),
    description: row.description || '',
    path: row.path || '',
    extractedText: row.extracted_text || '',
  };
  const nextHash = contentHash(buildEmbeddingContent(input));
  if (row.embedding_hash === nextHash) return;
  const embedding = await provider.createEmbedding(input);
  if (!embedding) throw new Error('Embedding provider returned no vector');
  upsertBookEmbedding(row.id, embedding.model, embedding.dimensions, embedding.vector, embedding.contentHash);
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
