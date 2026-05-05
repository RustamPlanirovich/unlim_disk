import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { float32ArrayToBuffer } from './embeddingProvider';

const DATA_DIR = path.join(process.cwd(), 'data');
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
  `);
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
    id: Number(row.id),
    groupId: String(row.group_id),
    filename: String(row.filename || ''),
    title: String(row.title || ''),
    titleNormalized: String(row.title_normalized || ''),
    author: String(row.author || ''),
    authorNormalized: String(row.author_normalized || ''),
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
    metadataScore: Number(row.metadata_score) || 0,
    contentScore: Number(row.content_score) || 0,
    searchTextHash: String(row.search_text_hash || ''),
    embeddingHash: String(row.embedding_hash || ''),
    embeddingModel: String(row.embedding_model || ''),
    embeddingDimensions: row.embedding_dimensions == null ? null : Number(row.embedding_dimensions),
    indexedAt: Number(row.indexed_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    deletedAt: row.deleted_at == null ? null : Number(row.deleted_at),
  };
}

export function upsertBookSearchDocuments(documents: BookSearchDocument[]): void {
  if (documents.length === 0) return;
  const database = getBookSearchDb();
  const now = Date.now();
  const upsert = database.prepare(`
    INSERT INTO books (
      id, group_id, filename, title, title_normalized, author, author_normalized, year,
      language, path, size, mime_type, category, description, tags_json, cover_url,
      is_chunked, chunk_ids_json, metadata_score, content_score, search_text_hash,
      indexed_at, updated_at, deleted_at
    ) VALUES (
      @id, @groupId, @filename, @title, @titleNormalized, @author, @authorNormalized, @year,
      @language, @path, @size, @mimeType, @category, @description, @tagsJson, @coverUrl,
      @isChunked, @chunkIdsJson, @metadataScore, @contentScore, @searchTextHash,
      @indexedAt, @updatedAt, @deletedAt
    )
    ON CONFLICT(id) DO UPDATE SET
      group_id = excluded.group_id,
      filename = excluded.filename,
      title = excluded.title,
      title_normalized = excluded.title_normalized,
      author = excluded.author,
      author_normalized = excluded.author_normalized,
      year = excluded.year,
      language = excluded.language,
      path = excluded.path,
      size = excluded.size,
      mime_type = excluded.mime_type,
      category = excluded.category,
      description = excluded.description,
      tags_json = excluded.tags_json,
      cover_url = excluded.cover_url,
      is_chunked = excluded.is_chunked,
      chunk_ids_json = excluded.chunk_ids_json,
      metadata_score = excluded.metadata_score,
      content_score = excluded.content_score,
      search_text_hash = excluded.search_text_hash,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
  `);
  const deleteFts = database.prepare('DELETE FROM book_search_fts WHERE rowid = ?');
  const insertFts = database.prepare(`
    INSERT INTO book_search_fts(rowid, title, author, filename, description, tags, path, extracted_text)
    VALUES (@id, @title, @author, @filename, @description, @tags, @path, @extractedText)
  `);

  database.transaction((items: BookSearchDocument[]) => {
    for (const doc of items) {
      const row = {
        id: doc.id,
        groupId: doc.groupId,
        filename: doc.filename,
        title: doc.title,
        titleNormalized: normalizeSearchText(doc.title),
        author: doc.author,
        authorNormalized: normalizeSearchText(doc.author),
        year: doc.year,
        language: doc.language,
        path: doc.path,
        size: doc.size,
        mimeType: doc.mimeType,
        category: doc.category,
        description: doc.description,
        tagsJson: JSON.stringify(doc.tags),
        coverUrl: doc.coverUrl,
        isChunked: doc.isChunked ? 1 : 0,
        chunkIdsJson: JSON.stringify(doc.chunkIds),
        metadataScore: doc.metadataScore,
        contentScore: doc.contentScore,
        searchTextHash: makeSearchTextHash(doc),
        indexedAt: now,
        updatedAt: now,
        deletedAt: doc.deletedAt,
      };
      upsert.run(row);
      deleteFts.run(doc.id);
      if (doc.deletedAt === null) {
        insertFts.run({
          id: doc.id,
          title: doc.title,
          author: doc.author,
          filename: doc.filename,
          description: doc.description,
          tags: doc.tags.join(' '),
          path: doc.path,
          extractedText: doc.extractedText,
        });
      }
    }
  })(documents);
}

export function markMissingBooksDeleted(groupId: string, liveBookIds: number[]): number {
  const database = getBookSearchDb();
  const rows = database.prepare('SELECT id FROM books WHERE group_id = ? AND deleted_at IS NULL').all(groupId) as Array<{ id: number }>;
  const liveIds = new Set(liveBookIds);
  const missingIds = rows.map(row => row.id).filter(id => !liveIds.has(id));
  if (missingIds.length === 0) return 0;
  const now = Date.now();
  const update = database.prepare('UPDATE books SET deleted_at = ?, updated_at = ? WHERE id = ?');
  const deleteFts = database.prepare('DELETE FROM book_search_fts WHERE rowid = ?');
  database.transaction((ids: number[]) => {
    for (const id of ids) {
      update.run(now, now, id);
      deleteFts.run(id);
    }
  })(missingIds);
  return missingIds.length;
}

export function markBookSearchItemsDeleted(groupId: string, ids: number[]): number {
  if (ids.length === 0) return 0;
  const database = getBookSearchDb();
  const now = Date.now();
  const update = database.prepare('UPDATE books SET deleted_at = ?, updated_at = ? WHERE group_id = ? AND id = ? AND deleted_at IS NULL');
  const deleteFts = database.prepare('DELETE FROM book_search_fts WHERE rowid = ?');
  let changed = 0;
  database.transaction((bookIds: number[]) => {
    for (const id of bookIds) {
      const result = update.run(now, now, groupId, id);
      deleteFts.run(id);
      changed += result.changes;
    }
  })(ids);
  return changed;
}

export function updateBookExtractedText(bookId: number, firstPages: string, toc = '', metadataRaw = '', extractorVersion = 'sample-v1'): void {
  const database = getBookSearchDb();
  const now = Date.now();
  database.transaction(() => {
    database.prepare(`
      INSERT INTO book_extracted_text (book_id, toc, first_pages, metadata_raw, extracted_at, extractor_version)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(book_id) DO UPDATE SET
        toc = excluded.toc,
        first_pages = excluded.first_pages,
        metadata_raw = excluded.metadata_raw,
        extracted_at = excluded.extracted_at,
        extractor_version = excluded.extractor_version
    `).run(bookId, toc, firstPages, metadataRaw, now, extractorVersion);
    database.prepare(`
      UPDATE books
      SET content_score = ?, updated_at = ?
      WHERE id = ?
    `).run(firstPages ? 0.2 : 0, now, bookId);

    const row = database.prepare(`
      SELECT id, title, author, filename, description, tags_json, path, deleted_at
      FROM books
      WHERE id = ?
    `).get(bookId) as {
      id: number;
      title: string | null;
      author: string | null;
      filename: string | null;
      description: string | null;
      tags_json: string | null;
      path: string | null;
      deleted_at: number | null;
    } | undefined;
    if (!row) return;
    database.prepare('DELETE FROM book_search_fts WHERE rowid = ?').run(bookId);
    if (row.deleted_at == null) {
      database.prepare(`
        INSERT INTO book_search_fts(rowid, title, author, filename, description, tags, path, extracted_text)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.id,
        row.title || '',
        row.author || '',
        row.filename || '',
        row.description || '',
        parseJsonStringArray(row.tags_json).join(' '),
        row.path || '',
        firstPages,
      );
    }
  })();
}

export function upsertBookEmbedding(bookId: number, model: string, dimensions: number, vector: Float32Array, contentHash: string): void {
  const database = getBookSearchDb();
  const now = Date.now();
  database.prepare(`
    INSERT INTO book_embeddings (book_id, model, dimensions, vector, content_hash, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(book_id, model) DO UPDATE SET
      dimensions = excluded.dimensions,
      vector = excluded.vector,
      content_hash = excluded.content_hash,
      updated_at = excluded.updated_at
  `).run(bookId, model, dimensions, float32ArrayToBuffer(vector), contentHash, now, now);
  database.prepare(`
    UPDATE books
    SET embedding_hash = ?, embedding_model = ?, embedding_dimensions = ?, updated_at = ?
    WHERE id = ?
  `).run(contentHash, model, dimensions, now, bookId);
}

export function countIndexedBooks(groupId?: string): number {
  const database = getBookSearchDb();
  const row = groupId
    ? database.prepare('SELECT COUNT(*) AS count FROM books WHERE group_id = ? AND deleted_at IS NULL').get(groupId)
    : database.prepare('SELECT COUNT(*) AS count FROM books WHERE deleted_at IS NULL').get();
  return Number((row as { count: number }).count) || 0;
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
  failedJobs: number;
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

export function getBookSearchStats(groupId?: string, activeEmbeddingModel = '', activeEmbeddingDimensions: number | null = null): BookSearchStats {
  const database = getBookSearchDb();
  const groupClause = groupId ? 'AND group_id = @groupId' : '';
  const params = groupId ? { groupId } : {};
  const bookRow = database.prepare(`
    SELECT
      COUNT(*) AS totalBooks,
      SUM(CASE WHEN description IS NOT NULL AND description != '' THEN 1 ELSE 0 END) AS booksWithDescription,
      SUM(CASE WHEN embedding_model IS NOT NULL AND embedding_model != '' THEN 1 ELSE 0 END) AS booksWithEmbeddings,
      SUM(CASE WHEN EXISTS (
        SELECT 1 FROM book_extracted_text et
        WHERE et.book_id = books.id
          AND et.first_pages IS NOT NULL
          AND et.first_pages != ''
      ) THEN 1 ELSE 0 END) AS booksWithExtractedText
    FROM books
    WHERE deleted_at IS NULL
      ${groupClause}
  `).get(params) as { totalBooks: number; booksWithDescription: number | null; booksWithEmbeddings: number | null; booksWithExtractedText: number | null };
  const staleEmbeddingRows = activeEmbeddingModel
    ? countStaleBookEmbeddings({
        ...(groupId ? { groupId } : {}),
        activeModel: activeEmbeddingModel,
        activeDimensions: activeEmbeddingDimensions,
      })
    : 0;
  const jobRow = database.prepare(`
    SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingJobs,
      SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS runningJobs,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedJobs
    FROM book_index_jobs
  `).get() as { pendingJobs: number | null; runningJobs: number | null; failedJobs: number | null };
  const latency = getBookSearchLatencyStats(groupId);
  const dbSizeBytes = fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0;
  return {
    dbPath: DB_FILE,
    dbSizeBytes,
    totalBooks: Number(bookRow.totalBooks) || 0,
    booksWithDescription: Number(bookRow.booksWithDescription) || 0,
    booksWithEmbeddings: Number(bookRow.booksWithEmbeddings) || 0,
    booksWithExtractedText: Number(bookRow.booksWithExtractedText) || 0,
    activeEmbeddingModel,
    staleEmbeddingRows,
    pendingJobs: Number(jobRow.pendingJobs) || 0,
    runningJobs: Number(jobRow.runningJobs) || 0,
    failedJobs: Number(jobRow.failedJobs) || 0,
    averageSearchLatencyMs: latency.averageSearchLatencyMs,
    p95SearchLatencyMs: latency.p95SearchLatencyMs,
    searchLatencySamples: latency.searchLatencySamples,
    lastRebuildAt: getBookSearchMetaNumber(groupId ? `last_rebuild_at:${groupId}` : 'last_rebuild_at'),
  };
}

export function recordBookSearchRebuild(groupId: string, timestamp = Date.now()): void {
  setBookSearchMeta(`last_rebuild_at:${groupId}`, String(timestamp), timestamp);
  setBookSearchMeta('last_rebuild_at', String(timestamp), timestamp);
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

export function countStaleBookEmbeddings(input: {
  groupId?: string;
  activeModel: string;
  activeDimensions?: number | null;
}): number {
  if (!input.activeModel) return 0;
  const database = getBookSearchDb();
  const groupClause = input.groupId ? 'AND b.group_id = @groupId' : '';
  const row = database.prepare(`
    SELECT COUNT(*) AS count
    FROM book_embeddings e
    JOIN books b ON b.id = e.book_id
    WHERE (
      e.model != @activeModel
      OR (@activeDimensions IS NOT NULL AND (e.dimensions IS NULL OR e.dimensions != @activeDimensions))
    )
      ${groupClause}
  `).get({
    groupId: input.groupId,
    activeModel: input.activeModel,
    activeDimensions: input.activeDimensions ?? null,
  }) as { count: number };
  return Number(row.count) || 0;
}

export function cleanupStaleBookEmbeddings(input: {
  groupId?: string;
  activeModel: string;
  activeDimensions?: number | null;
}): StaleEmbeddingCleanupResult {
  if (!input.activeModel) throw new Error('Active embedding model is required');
  const database = getBookSearchDb();
  const now = Date.now();
  const groupBooksClause = input.groupId ? 'AND group_id = @groupId' : '';
  const groupEmbeddingsClause = input.groupId ? 'AND b.group_id = @groupId' : '';
  const params = {
    groupId: input.groupId,
    activeModel: input.activeModel,
    activeDimensions: input.activeDimensions ?? null,
    now,
  };

  return database.transaction(() => {
    const deletedEmbeddings = database.prepare(`
      DELETE FROM book_embeddings
      WHERE rowid IN (
        SELECT e.rowid
        FROM book_embeddings e
        JOIN books b ON b.id = e.book_id
        WHERE (
          e.model != @activeModel
          OR (@activeDimensions IS NOT NULL AND (e.dimensions IS NULL OR e.dimensions != @activeDimensions))
        )
          ${groupEmbeddingsClause}
      )
    `).run(params).changes;

    const resetBooks = database.prepare(`
      UPDATE books
      SET embedding_hash = NULL,
          embedding_model = NULL,
          embedding_dimensions = NULL,
          updated_at = @now
      WHERE embedding_model IS NOT NULL
        AND embedding_model != ''
        AND (
          embedding_model != @activeModel
          OR (@activeDimensions IS NOT NULL AND (embedding_dimensions IS NULL OR embedding_dimensions != @activeDimensions))
        )
        ${groupBooksClause}
    `).run(params).changes;

    return {
      activeModel: input.activeModel,
      activeDimensions: input.activeDimensions ?? null,
      deletedEmbeddings,
      resetBooks,
    };
  })();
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
    id: Number(row.id),
    groupId: String(row.group_id),
    query: String(row.query || ''),
    expectedBookIds: parseJsonNumberArray(row.expected_ids_json),
    manualRating: row.manual_rating == null ? null : Number(row.manual_rating),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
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
