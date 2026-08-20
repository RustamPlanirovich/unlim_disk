import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { float32ArrayToBuffer } from './embeddingProvider';
import { isPermanentFailure, stripPermanentPrefix } from './permanentError';
import { deleteStaleEmbeddings } from './embeddingStore';
import { getJobCounts, listFailedJobs } from './jobStore';
import {
  countBooks as countBooksInStore,
  countBooksWithOtherEmbeddingModel,
  getBook,
  getBooksByIds,
  getCoverageCounts,
  getFtsRowids,
  listBookIds,
  listBooksForDedup,
  markBookEmbedded as markEmbedded,
  resetStaleEmbeddingMarks,
  updateExtractedText,
  upsertBookExtras,
} from './bookStore';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();
const DB_FILE = path.join(DATA_DIR, 'book-search.db');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

let db: Database.Database | null = null;

export interface BookSearchDocument {
  id: number;
  groupId: string;
  filename: string;
  title: string;
  author: string;
  year: string;
  language: string;
  path: string;
  size: number;
  mimeType: string;
  category: string;
  description: string;
  tags: string[];
  coverUrl: string;
  isChunked: boolean;
  chunkIds: number[];
  extractedText: string;
  metadataScore: number;
  contentScore: number;
  deletedAt: number | null;
}

export interface StoredBookSearchDocument extends BookSearchDocument {
  titleNormalized: string;
  authorNormalized: string;
  indexedAt: number;
  updatedAt: number;
  searchTextHash: string;
  embeddingHash: string;
  embeddingModel: string;
  embeddingDimensions: number | null;
}

export interface BookEmbeddingRow {
  bookId: number;
  model: string;
  dimensions: number;
  vector: Buffer;
  contentHash: string;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function initDb(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY,
      group_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      title TEXT,
      title_normalized TEXT,
      author TEXT,
      author_normalized TEXT,
      year TEXT,
      language TEXT,
      path TEXT NOT NULL,
      size INTEGER DEFAULT 0,
      mime_type TEXT NOT NULL,
      category TEXT,
      description TEXT,
      tags_json TEXT,
      cover_url TEXT,
      is_chunked INTEGER DEFAULT 0,
      chunk_ids_json TEXT,
      metadata_score REAL DEFAULT 0,
      content_score REAL DEFAULT 0,
      search_text_hash TEXT,
      embedding_hash TEXT,
      embedding_model TEXT,
      embedding_dimensions INTEGER,
      indexed_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_books_group_id ON books(group_id);
    CREATE INDEX IF NOT EXISTS idx_books_path ON books(path);
    CREATE INDEX IF NOT EXISTS idx_books_author ON books(author_normalized);
    CREATE INDEX IF NOT EXISTS idx_books_year ON books(year);
    CREATE INDEX IF NOT EXISTS idx_books_category ON books(category);
    CREATE INDEX IF NOT EXISTS idx_books_deleted ON books(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_books_embedding_model ON books(embedding_model);

    CREATE VIRTUAL TABLE IF NOT EXISTS book_search_fts USING fts5(
      title,
      author,
      filename,
      description,
      tags,
      path,
      extracted_text,
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TABLE IF NOT EXISTS book_embeddings (
      book_id INTEGER NOT NULL,
      model TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      vector BLOB NOT NULL,
      content_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (book_id, model),
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS book_index_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 100,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      run_after INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_book_jobs_status ON book_index_jobs(status, priority, run_after);
    CREATE INDEX IF NOT EXISTS idx_book_jobs_book_type ON book_index_jobs(book_id, type);

    CREATE TABLE IF NOT EXISTS book_extracted_text (
      book_id INTEGER PRIMARY KEY,
      toc TEXT,
      first_pages TEXT,
      metadata_raw TEXT,
      extracted_at INTEGER NOT NULL,
      extractor_version TEXT NOT NULL,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS book_search_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT,
      query TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      result_count INTEGER NOT NULL,
      candidate_count INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_book_search_metrics_group_time ON book_search_metrics(group_id, created_at);

    CREATE TABLE IF NOT EXISTS book_search_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS book_search_eval_queries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL,
      query TEXT NOT NULL,
      expected_ids_json TEXT NOT NULL,
      manual_rating REAL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(group_id, query)
    );

    CREATE INDEX IF NOT EXISTS idx_book_search_eval_group ON book_search_eval_queries(group_id, updated_at);

    CREATE TABLE IF NOT EXISTS book_user_state (
      book_id INTEGER PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'unread',
      rating INTEGER,
      notes TEXT,
      read_at INTEGER,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_book_user_state_status ON book_user_state(status);

    CREATE TABLE IF NOT EXISTS book_edition_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL,
      canonical_title TEXT NOT NULL,
      canonical_author TEXT,
      member_count INTEGER NOT NULL DEFAULT 0,
      primary_book_id INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_edition_groups_group ON book_edition_groups(group_id);

    CREATE TABLE IF NOT EXISTS book_edition_members (
      edition_id INTEGER NOT NULL,
      book_id INTEGER NOT NULL,
      similarity REAL NOT NULL,
      PRIMARY KEY (edition_id, book_id),
      FOREIGN KEY (edition_id) REFERENCES book_edition_groups(id) ON DELETE CASCADE,
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_edition_members_book ON book_edition_members(book_id);

    CREATE TABLE IF NOT EXISTS book_recommendation_ratings (
      recommendation_id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      verdict TEXT NOT NULL,
      score INTEGER,
      notes TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_book_rec_ratings_group ON book_recommendation_ratings(group_id, updated_at);
  `);
}

const DEFAULT_SEARCH_WEIGHTS: SearchWeights = {
  keyword: 0.45,
  semantic: 0.35,
  metadata: 0.10,
  exact: 0.07,
  content: 0.03,
};

export interface SearchWeights {
  keyword: number;
  semantic: number;
  metadata: number;
  exact: number;
  content: number;
}

export interface BookUserState {
  bookId: number;
  status: 'unread' | 'reading' | 'read' | 'skipped';
  rating: number | null;
  notes: string;
  readAt: number | null;
  updatedAt: number;
}

export interface EditionGroupRow {
  id: number;
  groupId: string;
  canonicalTitle: string;
  canonicalAuthor: string;
  memberCount: number;
  primaryBookId: number | null;
  createdAt: number;
  updatedAt: number;
}

export function getBookSearchDb(): Database.Database {
  if (db) return db;
  ensureDataDir();
  db = new Database(DB_FILE);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  initDb(db);
  return db;
}


export function getBookSearchDbPath(): string {
  return DB_FILE;
}

/**
 * Truncates the write-ahead log.
 *
 * Continuous indexing keeps a reader open often enough that SQLite's automatic
 * checkpoints rarely complete, and the -wal file grows without bound (it has
 * been observed at 389 MB against a 1.4 GB database). TRUNCATE is a no-op when
 * another connection is mid-read, so this is safe to call on a live database.
 *
 * Returns the size of the WAL file before the attempt, in bytes.
 */
export function checkpointBookSearchDb(): number {
  const walFile = `${DB_FILE}-wal`;
  let sizeBefore = 0;
  try {
    sizeBefore = fs.statSync(walFile).size;
  } catch {
    return 0;
  }

  getBookSearchDb().pragma('wal_checkpoint(TRUNCATE)');
  return sizeBefore;
}

export function closeBookSearchDb(): void {
  if (!db) return;
  db.close();
  db = null;
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function rowToBookSearchDocument(row: any): StoredBookSearchDocument {
  return {
    id: Number(row['id']),
    groupId: String(row.group_id),
    filename: String(row.filename || ''),
    title: String(row['title'] ?? ''),
    titleNormalized: String(row['title_normalized'] ?? ''),
    author: String(row.author || ''),
    authorNormalized: String(row['author_normalized'] ?? ''),
    year: String(row.year || ''),
    language: String(row.language || ''),
    path: String(row.path || '/'),
    size: Number(row.size) || 0,
    mimeType: String(row.mime_type || 'application/octet-stream'),
    category: String(row.category || ''),
    description: String(row.description || ''),
    tags: parseJsonStringArray(row.tags_json),
    coverUrl: String(row.cover_url || ''),
    isChunked: Boolean(row.is_chunked),
    chunkIds: parseJsonNumberArray(row.chunk_ids_json),
    extractedText: String(row.extracted_text || ''),
    metadataScore: Number(row['metadata_score']) || 0,
    contentScore: Number(row.content_score) || 0,
    searchTextHash: String(row.search_text_hash || ''),
    embeddingHash: String(row.embedding_hash || ''),
    embeddingModel: String(row.embedding_model || ''),
    embeddingDimensions: row.embedding_dimensions == null ? null : Number(row.embedding_dimensions),
    indexedAt: Number(row.indexed_at) || 0,
    updatedAt: Number(row['updated_at']) || 0,
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
  };
}

/**
 * Writes book rows and refreshes their full-text entries.
 *
 * The rows live in Postgres now; the FTS5 index stays in SQLite, where it keeps
 * its own copy of the searchable text. So this writes to both — the row is the
 * record, the index is a derived thing rebuilt from it.
 */
export async function upsertBookSearchDocuments(documents: BookSearchDocument[]): Promise<void> {
  if (documents.length === 0) return;
  const now = Date.now();

  // Only what the search itself works out. Name, path, author and the rest are
  // the library index's to keep, and copying them here is what used to need a
  // mirror to stay honest.
  await upsertBookExtras(documents.map(doc => ({
    group_id: doc.groupId,
    id: doc.id,
    title: doc.title,
    title_normalized: normalizeSearchText(doc.title),
    author_normalized: normalizeSearchText(doc.author),
    language: doc.language,
    metadata_score: doc.metadataScore,
    content_score: doc.contentScore,
    search_text_hash: makeSearchTextHash(doc),
    indexed_at: now,
    updated_at: now,
  })));

  await refreshFtsEntries(documents);
}

/**
 * The SQLite side of a book write: the full-text index and nothing else.
 *
 * FTS5 addresses rows by a single integer, which a group and an id together
 * cannot be — so each book carries a surrogate `fts_rowid`, and that is what
 * the index is keyed by.
 */
async function refreshFtsEntries(documents: BookSearchDocument[]): Promise<void> {
  if (documents.length === 0) return;
  const byGroup = new Map<string, BookSearchDocument[]>();
  for (const doc of documents) {
    const bucket = byGroup.get(doc.groupId) ?? [];
    bucket.push(doc);
    byGroup.set(doc.groupId, bucket);
  }

  const database = getBookSearchDb();
  const deleteFts = database.prepare('DELETE FROM book_search_fts WHERE rowid = ?');
  const insertFts = database.prepare(`
    INSERT INTO book_search_fts(rowid, title, author, filename, description, tags, path, extracted_text)
    VALUES (@rowid, @title, @author, @filename, @description, @tags, @path, @extractedText)
  `);

  for (const [groupId, docs] of byGroup) {
    const rowids = await getFtsRowids(groupId, docs.map(doc => doc.id));
    database.transaction((items: BookSearchDocument[]) => {
      for (const doc of items) {
        const rowid = rowids.get(doc.id);
        if (rowid === undefined) continue;
        deleteFts.run(rowid);
        if (doc.deletedAt !== null) continue;
        insertFts.run({
          rowid,
          title: doc.title,
          author: doc.author,
          filename: doc.filename,
          description: doc.description,
          tags: doc.tags.join(' '),
          path: doc.path,
          extractedText: doc.extractedText,
        });
      }
    })(docs);
  }
}

async function removeFtsEntries(groupId: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const rowids = await getFtsRowids(groupId, ids);
  const database = getBookSearchDb();
  const deleteFts = database.prepare('DELETE FROM book_search_fts WHERE rowid = ?');
  database.transaction((values: number[]) => {
    for (const rowid of values) deleteFts.run(rowid);
  })([...rowids.values()]);
}

/** Books the search still indexes that the library no longer lists. */
async function listBookIdsMissingFrom(groupId: string, liveBookIds: number[]): Promise<number[]> {
  return listBookIds(
    `SELECT id FROM books WHERE group_id = $1 AND NOT (id = ANY($2::bigint[]))`,
    [groupId, liveBookIds]);
}

/**
 * Deletion is a fact about the file, and the file's row already carries it —
 * the view reads `deleted_at` straight from the library index. What is left
 * here is the full-text index, which has to be told.
 */
export async function markMissingBooksDeleted(groupId: string, liveBookIds: number[]): Promise<number> {
  const stale = await listBookIdsMissingFrom(groupId, liveBookIds);
  await removeFtsEntries(groupId, stale);
  return stale.length;
}

export async function markBookSearchItemsDeleted(groupId: string, ids: number[]): Promise<number> {
  if (ids.length === 0) return 0;
  await removeFtsEntries(groupId, ids);
  return ids.length;
}

export async function updateBookExtractedText(
  groupId: string,
  bookId: number,
  firstPages: string,
  toc = '',
  metadataRaw = '',
  extractorVersion = 'sample-v1',
): Promise<void> {
  const book = await getBook(groupId, bookId);
  if (!book) return;

  await updateExtractedText({
    groupId,
    bookId,
    toc,
    firstPages,
    metadataRaw,
    extractorVersion,
    contentScore: firstPages.trim() ? 1 : 0,
  });

  // The full-text entry carries a copy of the extracted text, so it is
  // rewritten alongside the row it describes.
  if (book.fts_rowid === undefined) return;
  const database = getBookSearchDb();
  database.prepare('DELETE FROM book_search_fts WHERE rowid = ?').run(book.fts_rowid);
  if (book.deleted_at == null) {
    database.prepare(`
      INSERT INTO book_search_fts(rowid, title, author, filename, description, tags, path, extracted_text)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      book.fts_rowid,
      book.title || '',
      book.author || '',
      book.filename || '',
      book.description || '',
      parseJsonStringArray(book.tags_json).join(' '),
      book.path || '',
      firstPages,
    );
  }
}

export async function markBookEmbedded(
  groupId: string, bookId: number, model: string, dimensions: number, contentHash: string,
): Promise<void> {
  await markEmbedded(groupId, bookId, model, dimensions, contentHash);
}

export async function countIndexedBooks(groupId?: string): Promise<number> {
  return countBooksInStore(groupId);
}

export interface BookSearchStats {
  dbPath: string;
  dbSizeBytes: number;
  totalBooks: number;
  booksWithDescription: number;
  booksWithEmbeddings: number;
  booksWithExtractedText: number;
  activeEmbeddingModel: string;
  staleEmbeddingRows: number;
  pendingJobs: number;
  runningJobs: number;
  /** Distinct books with at least one failed job, not the number of failed rows. */
  failedJobs: number;
  pendingByType: Record<string, number>;
  averageSearchLatencyMs: number | null;
  p95SearchLatencyMs: number | null;
  searchLatencySamples: number;
  lastRebuildAt: number | null;
}

export interface BookSearchEvalQuery {
  id: number;
  groupId: string;
  query: string;
  expectedBookIds: number[];
  manualRating: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BookSearchEvalSetSummary {
  queryCount: number;
  evaluatedQueryCount: number;
  expectedBookCount: number;
}

export interface StaleEmbeddingCleanupResult {
  activeModel: string;
  activeDimensions: number | null;
  deletedEmbeddings: number;
  resetBooks: number;
}

export interface BookSearchDbExportResult {
  path: string;
  sizeBytes: number;
  createdAt: number;
}

export async function getBookSearchStats(groupId?: string, activeEmbeddingModel = '', activeEmbeddingDimensions: number | null = null): Promise<BookSearchStats> {
  const database = getBookSearchDb();
  const groupClause = groupId ? 'AND group_id = @groupId' : '';
  const params = groupId ? { groupId } : {};
  const coverage = await getCoverageCounts(groupId);
  const staleEmbeddingRows = activeEmbeddingModel
    ? await countStaleBookEmbeddings({
        ...(groupId ? { groupId } : {}),
        activeModel: activeEmbeddingModel,
        activeDimensions: activeEmbeddingDimensions,
      })
    : 0;
  // The queue lives in Postgres; these are its counters.
  const jobCounts = await getJobCounts();
  const latency = getBookSearchLatencyStats(groupId);
  const dbSizeBytes = fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0;
  return {
    dbPath: DB_FILE,
    dbSizeBytes,
    totalBooks: coverage.totalBooks,
    booksWithDescription: coverage.booksWithDescription,
    booksWithEmbeddings: coverage.booksWithEmbeddings,
    booksWithExtractedText: coverage.booksWithExtractedText,
    activeEmbeddingModel,
    staleEmbeddingRows,
    pendingJobs: jobCounts.pendingJobs,
    runningJobs: jobCounts.runningJobs,
    failedJobs: jobCounts.failedJobs,
    pendingByType: jobCounts.pendingByType,
    averageSearchLatencyMs: latency.averageSearchLatencyMs,
    p95SearchLatencyMs: latency.p95SearchLatencyMs,
    searchLatencySamples: latency.searchLatencySamples,
    lastRebuildAt: getBookSearchMetaNumber(groupId ? `last_rebuild_at:${groupId}` : 'last_rebuild_at'),
  };
}

export interface FailedIndexJobBook {
  bookId: number;
  filename: string;
  path: string;
  size: number;
  mimeType: string;
  /** Job types that failed for this book, e.g. `extract-text`, `cover`. */
  types: string[];
  error: string;
  /** True when the reader gave up on purpose: retrying cannot help. */
  permanent: boolean;
  attempts: number;
  updatedAt: number;
}

export interface FailedIndexJobList {
  items: FailedIndexJobBook[];
  /** Books with a failed job, which can exceed `items.length` when capped. */
  total: number;
}

/**
 * The books the indexer could not read, one row per book, newest failure first.
 * Backs the "ошибки" panel on the analytics page: the counter alone says how
 * many files are broken but not which ones, and every one of them needs a
 * human decision (re-upload, delete, or leave).
 */
export async function listFailedIndexJobs(groupId?: string, limit = 500): Promise<FailedIndexJobList> {
  const failed = await listFailedJobs(limit);
  if (failed.items.length === 0) return { items: [], total: failed.total };

  // The queue knows book ids; what the panel shows about each book — its name,
  // folder and size — is still in the search index next door.
  const byGroup = new Map<string, number[]>();
  for (const item of failed.items) {
    const bucket = byGroup.get(item.groupId) ?? [];
    bucket.push(item.bookId);
    byGroup.set(item.groupId, bucket);
  }
  const loaded = await Promise.all([...byGroup].map(([group, ids]) => getBooksByIds(group, ids)));
  const bookById = new Map(loaded.flat()
    .filter(row => row.deleted_at == null)
    .map(row => [`${row.group_id}:${Number(row.id)}`, row]));

  const items = failed.items.flatMap(job => {
    const book = bookById.get(`${job.groupId}:${job.bookId}`);
    if (!book) return [];
    if (groupId && book.group_id !== groupId) return [];
    return [{
      bookId: job.bookId,
      filename: book.filename ?? '',
      path: book.path ?? '',
      size: Number(book.size) || 0,
      mimeType: book.mime_type ?? '',
      types: job.types,
      error: stripPermanentPrefix(job.error),
      permanent: isPermanentFailure(job.error),
      attempts: job.attempts,
      updatedAt: job.updatedAt,
    }];
  });

  return { items, total: failed.total };
}

export function recordBookSearchRebuild(groupId: string, timestamp = Date.now()): void {
  setBookSearchMeta(`last_rebuild_at:${groupId}`, String(timestamp), timestamp);
  setBookSearchMeta('last_rebuild_at', String(timestamp), timestamp);
}

/** A flag that has to outlive a deploy, e.g. "captions are pointless here". */
export function setBookSearchFlag(key: string, value: boolean): void {
  setBookSearchMeta(key, value ? '1' : '0');
}

export function getBookSearchFlag(key: string): boolean {
  const row = getBookSearchDb().prepare('SELECT value FROM book_search_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value === '1';
}

function setBookSearchMeta(key: string, value: string, updatedAt = Date.now()): void {
  const database = getBookSearchDb();
  database.prepare(`
    INSERT INTO book_search_meta (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run(key, value, updatedAt);
}

function getBookSearchMetaNumber(key: string): number | null {
  const database = getBookSearchDb();
  const row = database.prepare('SELECT value FROM book_search_meta WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return null;
  const value = Number(row.value);
  return Number.isFinite(value) ? value : null;
}

/**
 * Books whose recorded embedding was made by a different model than the one
 * configured now — that is, how many need re-embedding.
 *
 * Read from the book rows rather than from the vectors: the vectors live in
 * Postgres now, and this bookkeeping is what the queue acts on anyway.
 */
export async function countStaleBookEmbeddings(input: {
  groupId?: string;
  activeModel: string;
  activeDimensions?: number | null;
}): Promise<number> {
  if (!input.activeModel) return 0;
  return countBooksWithOtherEmbeddingModel(input.activeModel, input.activeDimensions ?? null, input.groupId);
}

/**
 * Forgets embeddings made by a previous model: the vectors themselves in
 * Postgres, and the bookkeeping on the book rows that keeps them out of the
 * re-embedding queue.
 */
export async function cleanupStaleBookEmbeddings(input: {
  groupId?: string;
  activeModel: string;
  activeDimensions?: number | null;
}): Promise<StaleEmbeddingCleanupResult> {
  if (!input.activeModel) throw new Error('Active embedding model is required');
  const deletedEmbeddings = await deleteStaleEmbeddings(input.activeModel);
  const resetBooks = await resetStaleEmbeddingMarks(input.activeModel, input.activeDimensions ?? null, input.groupId);

  return {
    activeModel: input.activeModel,
    activeDimensions: input.activeDimensions ?? null,
    deletedEmbeddings,
    resetBooks,
  };
}

export async function exportBookSearchDbSnapshot(): Promise<BookSearchDbExportResult> {
  const database = getBookSearchDb();
  const createdAt = Date.now();
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date(createdAt).toISOString().replace(/[:.]/g, '-');
  const target = path.join(BACKUP_DIR, `book-search-${stamp}.db`);
  await database.backup(target);
  const sizeBytes = fs.existsSync(target) ? fs.statSync(target).size : 0;
  return {
    path: target,
    sizeBytes,
    createdAt,
  };
}

export function recordBookSearchLatency(input: {
  groupId?: string;
  query: string;
  durationMs: number;
  resultCount: number;
  candidateCount: number;
}): void {
  const database = getBookSearchDb();
  const durationMs = Math.max(0, Math.round(input.durationMs));
  database.prepare(`
    INSERT INTO book_search_metrics (group_id, query, duration_ms, result_count, candidate_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    input.groupId || null,
    input.query.slice(0, 500),
    durationMs,
    Math.max(0, Math.floor(input.resultCount)),
    Math.max(0, Math.floor(input.candidateCount)),
    Date.now(),
  );
  database.prepare(`
    DELETE FROM book_search_metrics
    WHERE id NOT IN (
      SELECT id
      FROM book_search_metrics
      ORDER BY created_at DESC
      LIMIT 1000
    )
  `).run();
}

export function upsertBookSearchEvalQuery(input: {
  groupId: string;
  query: string;
  expectedBookIds: number[];
  manualRating?: number | null;
}): BookSearchEvalQuery {
  const database = getBookSearchDb();
  const query = input.query.trim().slice(0, 500);
  if (!query) throw new Error('Eval query is required');
  const expectedBookIds = [...new Set(input.expectedBookIds.map(Number).filter(Number.isFinite))];
  if (expectedBookIds.length === 0) throw new Error('Expected book ids are required');
  const now = Date.now();
  database.prepare(`
    INSERT INTO book_search_eval_queries (group_id, query, expected_ids_json, manual_rating, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(group_id, query) DO UPDATE SET
      expected_ids_json = excluded.expected_ids_json,
      manual_rating = excluded.manual_rating,
      updated_at = excluded.updated_at
  `).run(
    input.groupId,
    query,
    JSON.stringify(expectedBookIds),
    input.manualRating ?? null,
    now,
    now,
  );
  const saved = database.prepare(`
    SELECT id, group_id, query, expected_ids_json, manual_rating, created_at, updated_at
    FROM book_search_eval_queries
    WHERE group_id = ? AND query = ?
  `).get(input.groupId, query);
  if (!saved) throw new Error('Failed to save eval query');
  return rowToBookSearchEvalQuery(saved);
}

export function listBookSearchEvalQueries(groupId: string): BookSearchEvalQuery[] {
  const database = getBookSearchDb();
  const rows = database.prepare(`
    SELECT id, group_id, query, expected_ids_json, manual_rating, created_at, updated_at
    FROM book_search_eval_queries
    WHERE group_id = ?
    ORDER BY updated_at DESC, id DESC
  `).all(groupId);
  return rows.map(rowToBookSearchEvalQuery);
}

export function getBookSearchEvalSetSummary(groupId: string): BookSearchEvalSetSummary {
  const queries = listBookSearchEvalQueries(groupId);
  return {
    queryCount: queries.length,
    evaluatedQueryCount: queries.filter(query => query.expectedBookIds.length > 0).length,
    expectedBookCount: queries.reduce((sum, query) => sum + query.expectedBookIds.length, 0),
  };
}

function getBookSearchLatencyStats(groupId?: string): {
  averageSearchLatencyMs: number | null;
  p95SearchLatencyMs: number | null;
  searchLatencySamples: number;
} {
  const database = getBookSearchDb();
  const groupClause = groupId ? 'WHERE group_id = @groupId' : '';
  const params = groupId ? { groupId } : {};
  const rows = database.prepare(`
    SELECT duration_ms
    FROM book_search_metrics
    ${groupClause}
    ORDER BY created_at DESC
    LIMIT 500
  `).all(params) as Array<{ duration_ms: number }>;
  if (rows.length === 0) {
    return { averageSearchLatencyMs: null, p95SearchLatencyMs: null, searchLatencySamples: 0 };
  }

  const values = rows.map(row => Number(row.duration_ms) || 0).sort((a, b) => a - b);
  const total = values.reduce((sum, value) => sum + value, 0);
  const p95Index = Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * 0.95) - 1));
  return {
    averageSearchLatencyMs: Math.round(total / values.length),
    p95SearchLatencyMs: values[p95Index] ?? null,
    searchLatencySamples: values.length,
  };
}

function parseJsonStringArray(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseJsonNumberArray(value: unknown): number[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isFinite) : [];
  } catch {
    return [];
  }
}

function rowToBookSearchEvalQuery(row: any): BookSearchEvalQuery {
  return {
    id: Number(row['id']),
    groupId: String(row.group_id),
    query: String(row.query || ''),
    expectedBookIds: parseJsonNumberArray(row.expected_ids_json),
    manualRating: row.manual_rating == null ? null : Number(row.manual_rating),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row['updated_at']) || 0,
  };
}

export function getSearchWeights(groupId: string): SearchWeights {
  const database = getBookSearchDb();
  const row = database.prepare('SELECT value FROM book_search_meta WHERE key = ?').get(`weights:${groupId}`) as { value: string } | undefined;
  if (!row) return { ...DEFAULT_SEARCH_WEIGHTS };
  try {
    const parsed = JSON.parse(row.value) as Partial<SearchWeights>;
    return {
      keyword: clampWeight(parsed.keyword, DEFAULT_SEARCH_WEIGHTS.keyword),
      semantic: clampWeight(parsed.semantic, DEFAULT_SEARCH_WEIGHTS.semantic),
      metadata: clampWeight(parsed.metadata, DEFAULT_SEARCH_WEIGHTS.metadata),
      exact: clampWeight(parsed.exact, DEFAULT_SEARCH_WEIGHTS.exact),
      content: clampWeight(parsed.content, DEFAULT_SEARCH_WEIGHTS.content),
    };
  } catch {
    return { ...DEFAULT_SEARCH_WEIGHTS };
  }
}

export function setSearchWeights(groupId: string, weights: Partial<SearchWeights>): SearchWeights {
  const merged: SearchWeights = {
    keyword: clampWeight(weights.keyword, DEFAULT_SEARCH_WEIGHTS.keyword),
    semantic: clampWeight(weights.semantic, DEFAULT_SEARCH_WEIGHTS.semantic),
    metadata: clampWeight(weights.metadata, DEFAULT_SEARCH_WEIGHTS.metadata),
    exact: clampWeight(weights.exact, DEFAULT_SEARCH_WEIGHTS.exact),
    content: clampWeight(weights.content, DEFAULT_SEARCH_WEIGHTS.content),
  };
  setBookSearchMeta(`weights:${groupId}`, JSON.stringify(merged));
  return merged;
}

export function getDefaultSearchWeights(): SearchWeights {
  return { ...DEFAULT_SEARCH_WEIGHTS };
}

function clampWeight(value: unknown, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.min(1, numeric));
}

export function getBookUserState(bookId: number): BookUserState | null {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT book_id, status, rating, notes, read_at, updated_at
    FROM book_user_state
    WHERE book_id = ?
  `).get(bookId) as any;
  if (!row) return null;
  return rowToBookUserState(row);
}

export function listBookUserStates(bookIds: number[]): BookUserState[] {
  if (bookIds.length === 0) return [];
  const database = getBookSearchDb();
  const placeholders = bookIds.map(() => '?').join(',');
  const rows = database.prepare(`
    SELECT book_id, status, rating, notes, read_at, updated_at
    FROM book_user_state
    WHERE book_id IN (${placeholders})
  `).all(...bookIds) as any[];
  return rows.map(rowToBookUserState);
}

export function setBookUserState(input: {
  bookId: number;
  status?: BookUserState['status'];
  rating?: number | null;
  notes?: string;
}): BookUserState {
  const database = getBookSearchDb();
  const existing = getBookUserState(input.bookId);
  const status = input.status ?? existing?.status ?? 'unread';
  const rating = input.rating === undefined ? existing?.rating ?? null : input.rating;
  const notes = input.notes === undefined ? existing?.notes ?? '' : input.notes;
  const now = Date.now();
  const readAt = status === 'read' ? (existing?.readAt ?? now) : (status === 'unread' ? null : existing?.readAt ?? null);
  database.prepare(`
    INSERT INTO book_user_state (book_id, status, rating, notes, read_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id) DO UPDATE SET
      status = excluded.status,
      rating = excluded.rating,
      notes = excluded.notes,
      read_at = excluded.read_at,
      updated_at = excluded.updated_at
  `).run(input.bookId, status, rating, notes, readAt, now);
  return getBookUserState(input.bookId)!;
}

export async function listReadBookIds(groupId: string): Promise<number[]> {
  const rows = getBookSearchDb().prepare(`
    SELECT book_id FROM book_user_state WHERE status = 'read'
  `).all() as Array<{ book_id: number }>;
  const ids = rows.map(row => Number(row.book_id));
  if (ids.length === 0) return [];
  // Reading state is per person and stays local; which group a book belongs to
  // is a fact about the library, and that moved to Postgres.
  const books = await getBooksByIds(groupId, ids);
  return books.map(book => Number(book.id));
}

function rowToBookUserState(row: any): BookUserState {
  return {
    bookId: Number(row.book_id),
    status: (row.status as BookUserState['status']) || 'unread',
    rating: row.rating == null ? null : Number(row.rating),
    notes: String(row.notes || ''),
    readAt: row.read_at == null ? null : Number(row.read_at),
    updatedAt: Number(row['updated_at']) || 0,
  };
}

export function clearEditionGroups(groupId: string): number {
  const database = getBookSearchDb();
  return database.prepare('DELETE FROM book_edition_groups WHERE group_id = ?').run(groupId).changes;
}

export function createEditionGroup(input: {
  groupId: string;
  canonicalTitle: string;
  canonicalAuthor: string;
  members: Array<{ bookId: number; similarity: number }>;
  primaryBookId: number;
}): number {
  if (input.members.length === 0) return 0;
  const database = getBookSearchDb();
  const now = Date.now();
  const result = database.prepare(`
    INSERT INTO book_edition_groups (group_id, canonical_title, canonical_author, member_count, primary_book_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(input.groupId, input.canonicalTitle, input.canonicalAuthor, input.members.length, input.primaryBookId, now, now);
  const editionId = Number(result.lastInsertRowid);
  const insertMember = database.prepare(`
    INSERT INTO book_edition_members (edition_id, book_id, similarity)
    VALUES (?, ?, ?)
  `);
  database.transaction((members: typeof input.members) => {
    for (const member of members) insertMember.run(editionId, member.bookId, member.similarity);
  })(input.members);
  return editionId;
}

export function listEditionGroups(groupId: string): Array<EditionGroupRow & { memberBookIds: number[] }> {
  const database = getBookSearchDb();
  const rows = database.prepare(`
    SELECT id, group_id, canonical_title, canonical_author, member_count, primary_book_id, created_at, updated_at
    FROM book_edition_groups
    WHERE group_id = ?
    ORDER BY member_count DESC, id DESC
  `).all(groupId) as any[];
  if (rows.length === 0) return [];
  const memberRows = database.prepare(`
    SELECT edition_id, book_id
    FROM book_edition_members
    WHERE edition_id IN (${rows.map(() => '?').join(',')})
  `).all(...rows.map(row => Number(row['id']))) as Array<{ edition_id: number; book_id: number }>;
  const byEdition = new Map<number, number[]>();
  for (const member of memberRows) {
    const list = byEdition.get(Number(member.edition_id)) ?? [];
    list.push(Number(member.book_id));
    byEdition.set(Number(member.edition_id), list);
  }
  return rows.map(row => ({
    id: Number(row['id']),
    groupId: String(row.group_id),
    canonicalTitle: String(row.canonical_title || ''),
    canonicalAuthor: String(row.canonical_author || ''),
    memberCount: Number(row.member_count) || 0,
    primaryBookId: row.primary_book_id == null ? null : Number(row.primary_book_id),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row['updated_at']) || 0,
    memberBookIds: byEdition.get(Number(row['id'])) ?? [],
  }));
}

export function listEditionMembershipMap(groupId: string): Map<number, { editionId: number; primaryBookId: number | null }> {
  const database = getBookSearchDb();
  const rows = database.prepare(`
    SELECT m.book_id AS book_id, g.id AS edition_id, g.primary_book_id AS primary_book_id
    FROM book_edition_members m
    JOIN book_edition_groups g ON g.id = m.edition_id
    WHERE g.group_id = ?
  `).all(groupId) as Array<{ book_id: number; edition_id: number; primary_book_id: number | null }>;
  const map = new Map<number, { editionId: number; primaryBookId: number | null }>();
  for (const row of rows) {
    map.set(Number(row.book_id), {
      editionId: Number(row.edition_id),
      primaryBookId: row.primary_book_id == null ? null : Number(row.primary_book_id),
    });
  }
  return map;
}

export interface ExtendedBookSearchStats extends BookSearchStats {
  booksWithoutAuthor: number;
  booksWithoutDescription: number;
  booksWithoutTags: number;
  editionGroupCount: number;
  duplicateBookCount: number;
  readBookCount: number;
  ratedBookCount: number;
}

export async function getExtendedBookSearchStats(
  groupId: string,
  activeEmbeddingModel = '',
  activeEmbeddingDimensions: number | null = null,
): Promise<ExtendedBookSearchStats> {
  const base = await getBookSearchStats(groupId, activeEmbeddingModel, activeEmbeddingDimensions);
  const database = getBookSearchDb();
  const coverage = await getCoverageCounts(groupId);
  const editionRow = database.prepare(`
    SELECT
      COUNT(*) AS editionGroupCount,
      COALESCE(SUM(MAX(member_count - 1, 0)), 0) AS duplicateBookCount
    FROM book_edition_groups
    WHERE group_id = ?
  `).get(groupId) as { editionGroupCount: number | null; duplicateBookCount: number | null };
  // Reading state is local and small, so it is counted here and narrowed to
  // the group afterwards rather than joined across two databases.
  const userStates = database.prepare(`
    SELECT book_id, status, rating FROM book_user_state
  `).all() as Array<{ book_id: number; status: string; rating: number | null }>;
  const groupBookIds = new Set((await getBooksByIds(groupId, userStates.map(row => Number(row.book_id))))
    .map(book => Number(book.id)));
  const inGroup = userStates.filter(row => groupBookIds.has(Number(row.book_id)));
  const userStateRow = {
    readBookCount: inGroup.filter(row => row.status === 'read').length,
    ratedBookCount: inGroup.filter(row => row.rating != null).length,
  };

  return {
    ...base,
    booksWithoutAuthor: coverage.booksWithoutAuthor,
    booksWithoutDescription: coverage.booksWithoutDescription,
    booksWithoutTags: coverage.booksWithoutTags,
    editionGroupCount: Number(editionRow.editionGroupCount) || 0,
    duplicateBookCount: Number(editionRow.duplicateBookCount) || 0,
    readBookCount: Number(userStateRow.readBookCount) || 0,
    ratedBookCount: Number(userStateRow.ratedBookCount) || 0,
  };
}

export async function listBooksByGroupForDedup(groupId: string): Promise<Array<{ id: number; title: string; titleNormalized: string; authorNormalized: string; metadataScore: number; updatedAt: number }>> {
  const rows = await listBooksForDedup(groupId);
  return rows.map(row => ({
    id: Number(row['id']),
    title: String(row['title'] ?? ''),
    titleNormalized: String(row['title_normalized'] ?? ''),
    authorNormalized: String(row['author_normalized'] ?? ''),
    metadataScore: Number(row['metadata_score']) || 0,
    updatedAt: Number(row['updated_at']) || 0,
  }));
}

export function getCachedSearchMeta(key: string): { value: string; updatedAt: number } | null {
  const database = getBookSearchDb();
  const row = database.prepare('SELECT value, updated_at FROM book_search_meta WHERE key = ?').get(key) as { value: string; updated_at: number } | undefined;
  if (!row) return null;
  return { value: String(row.value), updatedAt: Number(row['updated_at']) };
}

export function setSearchMetaValue(key: string, value: string): void {
  setBookSearchMeta(key, value);
}

/** The library index is where a file's own fields live; this is the one door. */
async function writeItemMetadata(
  groupId: string,
  bookId: number,
  fields: { author: string; year: string; description: string; category: string; tags: string[] },
  fillEmptyOnly: boolean,
): Promise<void> {
  const { fillEmptyFileMetadata, updateFileMetadata } = await import('@/lib/diskIndex/db');
  if (fillEmptyOnly) {
    await fillEmptyFileMetadata(groupId, [bookId], {
      author: fields.author,
      year: fields.year,
      description: fields.description,
    });
    return;
  }
  await updateFileMetadata(groupId, [bookId], {
    author: fields.author,
    year: fields.year,
    description: fields.description,
    category: fields.category,
    tags: fields.tags,
  });
}

/**
 * Fills in what the indexer worked out about a book.
 *
 * Author, year, description and the rest are facts about the file, so they go
 * to the library index — the one place that holds them now. Only the derived
 * fields are written here. The mirror this used to need is gone with the
 * duplication that made it necessary.
 */
export async function applyPartialBookMetadata(input: {
  groupId: string;
  bookId: number;
  fields: Partial<Pick<BookSearchDocument, 'title' | 'author' | 'year' | 'language' | 'description' | 'category' | 'tags'>>;
  fillEmptyOnly?: boolean;
}): Promise<{ updated: boolean; book: StoredBookSearchDocument | null }> {
  const row = await getBook(input.groupId, input.bookId);
  if (!row) return { updated: false, book: null };
  const current = rowToBookSearchDocument(row);
  const fillOnly = input.fillEmptyOnly !== false;

  const next: BookSearchDocument = {
    ...current,
    title: pickField(current.title, input.fields.title, fillOnly),
    author: pickField(current.author, input.fields.author, fillOnly),
    year: pickField(current.year, input.fields.year, fillOnly),
    language: pickField(current.language, input.fields.language, fillOnly),
    description: pickField(current.description, input.fields.description, fillOnly),
    category: pickField(current.category, input.fields.category, fillOnly),
    tags: pickArrayField(current.tags, input.fields.tags, fillOnly),
  };

  if (
    next.title === current.title
    && next.author === current.author
    && next.year === current.year
    && next.language === current.language
    && next.description === current.description
    && next.category === current.category
    && JSON.stringify(next.tags) === JSON.stringify(current.tags)
  ) {
    return { updated: false, book: current };
  }

  // The library index owns these; writing them anywhere else is how the two
  // copies drifted apart in the first place.
  await writeItemMetadata(input.groupId, input.bookId, {
    author: next.author,
    year: next.year,
    description: next.description,
    category: next.category,
    tags: next.tags,
  }, fillOnly);

  next.metadataScore = computeMetadataScore(next);
  await upsertBookSearchDocuments([next]);
  const refreshed = await getBook(input.groupId, input.bookId);
  return { updated: true, book: refreshed ? rowToBookSearchDocument(refreshed) : null };
}

function pickField(current: string, candidate: string | undefined, fillOnly: boolean): string {
  const trimmed = (candidate || '').trim();
  if (!trimmed) return current;
  if (fillOnly && current.trim()) return current;
  return trimmed.slice(0, 4000);
}

function pickArrayField(current: string[], candidate: string[] | undefined, fillOnly: boolean): string[] {
  if (!Array.isArray(candidate) || candidate.length === 0) return current;
  if (fillOnly && current.length > 0) return current;
  const cleaned = [...new Set(candidate.map(item => String(item || '').trim()).filter(Boolean))].slice(0, 32);
  return cleaned.length > 0 ? cleaned : current;
}

export function computeMetadataScore(doc: Pick<BookSearchDocument, 'filename' | 'title' | 'author' | 'description' | 'tags' | 'year' | 'extractedText'>): number {
  let score = 0;
  if (doc.filename) score += 0.10;
  if (doc.title && doc.title.trim()) score += 0.20;
  if (doc.author && doc.author.trim()) score += 0.20;
  if (doc.description && doc.description.trim()) score += 0.25;
  if (doc.tags && doc.tags.length > 0) score += 0.15;
  if (doc.year && doc.year.trim()) score += 0.05;
  if (doc.extractedText && doc.extractedText.trim()) score += 0.20;
  return Math.min(1, score);
}

export interface RecommendationRating {
  recommendationId: string;
  groupId: string;
  topic: string;
  verdict: 'helpful' | 'partial' | 'not_helpful';
  score: number | null;
  notes: string;
  createdAt: number;
  updatedAt: number;
}

export interface RecommendationRatingsSummary {
  totalRatings: number;
  helpfulCount: number;
  partialCount: number;
  notHelpfulCount: number;
  averageScore: number | null;
}

export function setRecommendationRating(input: {
  recommendationId: string;
  groupId: string;
  topic: string;
  verdict: RecommendationRating['verdict'];
  score?: number | null;
  notes?: string;
}): RecommendationRating {
  const database = getBookSearchDb();
  const now = Date.now();
  const score = input.score == null ? null : Math.max(1, Math.min(5, Math.round(input.score)));
  const notes = (input.notes ?? '').slice(0, 4000);
  database.prepare(`
    INSERT INTO book_recommendation_ratings (recommendation_id, group_id, topic, verdict, score, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(recommendation_id) DO UPDATE SET
      verdict = excluded.verdict,
      score = excluded.score,
      notes = excluded.notes,
      updated_at = excluded.updated_at
  `).run(input.recommendationId, input.groupId, input.topic.slice(0, 500), input.verdict, score, notes, now, now);
  return getRecommendationRating(input.recommendationId)!;
}

export function getRecommendationRating(recommendationId: string): RecommendationRating | null {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT recommendation_id, group_id, topic, verdict, score, notes, created_at, updated_at
    FROM book_recommendation_ratings
    WHERE recommendation_id = ?
  `).get(recommendationId) as any;
  if (!row) return null;
  return rowToRecommendationRating(row);
}

export function listRecommendationRatings(groupId: string, recommendationIds?: string[]): RecommendationRating[] {
  const database = getBookSearchDb();
  if (recommendationIds && recommendationIds.length > 0) {
    const placeholders = recommendationIds.map(() => '?').join(',');
    const rows = database.prepare(`
      SELECT recommendation_id, group_id, topic, verdict, score, notes, created_at, updated_at
      FROM book_recommendation_ratings
      WHERE group_id = ? AND recommendation_id IN (${placeholders})
    `).all(groupId, ...recommendationIds) as any[];
    return rows.map(rowToRecommendationRating);
  }
  const rows = database.prepare(`
    SELECT recommendation_id, group_id, topic, verdict, score, notes, created_at, updated_at
    FROM book_recommendation_ratings
    WHERE group_id = ?
    ORDER BY updated_at DESC
  `).all(groupId) as any[];
  return rows.map(rowToRecommendationRating);
}

export function deleteRecommendationRating(recommendationId: string): boolean {
  const database = getBookSearchDb();
  return database.prepare('DELETE FROM book_recommendation_ratings WHERE recommendation_id = ?').run(recommendationId).changes > 0;
}

export function getRecommendationRatingsSummary(groupId: string): RecommendationRatingsSummary {
  const database = getBookSearchDb();
  const row = database.prepare(`
    SELECT
      COUNT(*) AS totalRatings,
      SUM(CASE WHEN verdict = 'helpful' THEN 1 ELSE 0 END) AS helpfulCount,
      SUM(CASE WHEN verdict = 'partial' THEN 1 ELSE 0 END) AS partialCount,
      SUM(CASE WHEN verdict = 'not_helpful' THEN 1 ELSE 0 END) AS notHelpfulCount,
      AVG(CASE WHEN score IS NOT NULL THEN score ELSE NULL END) AS averageScore
    FROM book_recommendation_ratings
    WHERE group_id = ?
  `).get(groupId) as { totalRatings: number; helpfulCount: number | null; partialCount: number | null; notHelpfulCount: number | null; averageScore: number | null };
  return {
    totalRatings: Number(row.totalRatings) || 0,
    helpfulCount: Number(row.helpfulCount) || 0,
    partialCount: Number(row.partialCount) || 0,
    notHelpfulCount: Number(row.notHelpfulCount) || 0,
    averageScore: row.averageScore == null ? null : Math.round(Number(row.averageScore) * 100) / 100,
  };
}

function rowToRecommendationRating(row: any): RecommendationRating {
  return {
    recommendationId: String(row.recommendation_id),
    groupId: String(row.group_id),
    topic: String(row.topic || ''),
    verdict: (row.verdict as RecommendationRating['verdict']) || 'partial',
    score: row.score == null ? null : Number(row.score),
    notes: String(row.notes || ''),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row['updated_at']) || 0,
  };
}

function makeSearchTextHash(doc: BookSearchDocument): string {
  const source = [
    doc.filename,
    doc.title,
    doc.author,
    doc.year,
    doc.language,
    doc.path,
    doc.category,
    doc.description,
    doc.tags.join('\n'),
    doc.extractedText,
  ].join('\u001f');
  let hash = 5381;
  for (let i = 0; i < source.length; i++) {
    hash = ((hash << 5) + hash) ^ source.charCodeAt(i);
  }
  return (hash >>> 0).toString(16);
}
