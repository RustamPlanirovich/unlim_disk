import { ensureSchema, query, withTransaction } from '@/lib/pg/client';
import { createLogger } from '@/lib/logger';

const logger = createLogger('book-store');

/**
 * The search side of a book: everything derived, and nothing that already
 * exists in the library index.
 *
 * The two tables used to describe the same file twice — name, path, size,
 * description, author and the rest lived in both — and keeping the copies in
 * step needed a mirror written by hand. They share a database now, so `books`
 * holds only what the search itself computes and reads the file's own facts
 * from `items` through the `book_documents` view.
 *
 * Keyed by `(group_id, id)` like `items`. It used to be keyed by `id` alone,
 * which cannot work: a Telegram message id is unique inside its group, and two
 * groups holding the same id meant one file's card silently replaced the
 * other's — 27 664 files in this library.
 */

export interface BookRow {
  group_id: string;
  id: number;
  filename: string;
  title: string | null;
  title_normalized: string | null;
  author: string | null;
  author_normalized: string | null;
  year: string | null;
  language: string | null;
  path: string;
  size: number | null;
  mime_type: string;
  category: string | null;
  description: string | null;
  tags_json: string | null;
  cover_url: string | null;
  is_chunked: number | null;
  chunk_ids_json: string | null;
  metadata_score: number | null;
  content_score: number | null;
  search_text_hash: string | null;
  embedding_hash: string | null;
  embedding_model: string | null;
  embedding_dimensions: number | null;
  indexed_at: number;
  updated_at: number;
  deleted_at: number | null;
  extracted_text?: string;
  fts_rowid?: number;
}

async function migrate(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS books (
      group_id text NOT NULL,
      id bigint NOT NULL,
      fts_rowid bigserial UNIQUE,
      title text,
      title_normalized text,
      author_normalized text,
      language text,
      metadata_score real DEFAULT 0,
      content_score real DEFAULT 0,
      search_text_hash text,
      embedding_hash text,
      embedding_model text,
      embedding_dimensions integer,
      indexed_at bigint NOT NULL,
      updated_at bigint NOT NULL,
      PRIMARY KEY (group_id, id)
    )
  `);
  await query('CREATE INDEX IF NOT EXISTS idx_books_model ON books (embedding_model)');
  await query('CREATE INDEX IF NOT EXISTS idx_books_score ON books (group_id, metadata_score)');
  await query(`
    CREATE TABLE IF NOT EXISTS book_extracted_text (
      group_id text NOT NULL,
      book_id bigint NOT NULL,
      toc text,
      first_pages text,
      metadata_raw text,
      extracted_at bigint NOT NULL,
      extractor_version text NOT NULL,
      PRIMARY KEY (group_id, book_id)
    )
  `);
  // One row per book, assembled from the file's own facts and the search's
  // derived ones. Everything that reads a book reads it from here.
  await query(`
    CREATE OR REPLACE VIEW book_documents AS
    SELECT
      i.group_id, i.id, b.fts_rowid,
      i.name AS filename,
      b.title, b.title_normalized,
      i.author, b.author_normalized,
      i.year, b.language,
      i.path, i.size, i.mime_type, i.category, i.description,
      COALESCE(i.tags, '[]') AS tags_json,
      i.cover_url, i.is_chunked, i.chunk_ids AS chunk_ids_json,
      b.metadata_score, b.content_score, b.search_text_hash,
      b.embedding_hash, b.embedding_model, b.embedding_dimensions,
      b.indexed_at, b.updated_at, i.deleted_at,
      COALESCE(t.first_pages, '') AS extracted_text
    FROM items i
    JOIN books b ON b.group_id = i.group_id AND b.id = i.id
    LEFT JOIN book_extracted_text t ON t.group_id = i.group_id AND t.book_id = i.id
    WHERE i.type = 'file'
  `);
  logger.info('Book store ready');
}

export function ensureBookStore(): Promise<void> {
  return ensureSchema('books', migrate);
}

/**
 * Text extracted from a book file is not guaranteed to be text: the extractor
 * falls back to raw bytes for formats it cannot parse. SQLite stored whatever
 * came out; Postgres rejects a NUL byte or half a surrogate pair and takes the
 * whole insert down with it.
 */
export function sanitizeText<T>(value: T): T {
  if (typeof value !== 'string') return value;
  return value
    .replace(/\u0000/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(^|[^\uD800-\uDBFF])([\uDC00-\uDFFF])/g, '$1') as unknown as T;
}

const EXTRA_COLUMNS = [
  'group_id', 'id', 'title', 'title_normalized', 'author_normalized', 'language',
  'metadata_score', 'content_score', 'search_text_hash', 'indexed_at', 'updated_at',
] as const;

/** Writes the derived half of a book. The file's own fields belong to `items`. */
export async function upsertBookExtras(rows: Array<Record<string, unknown>>): Promise<void> {
  if (rows.length === 0) return;
  await ensureBookStore();
  const updates = EXTRA_COLUMNS
    .filter(column => column !== 'group_id' && column !== 'id' && column !== 'indexed_at')
    .map(column => `${column} = EXCLUDED.${column}`)
    .join(', ');

  await withTransaction(async client => {
    const CHUNK = 500;
    for (let offset = 0; offset < rows.length; offset += CHUNK) {
      const chunk = rows.slice(offset, offset + CHUNK);
      const values: unknown[] = [];
      const tuples = chunk.map((row, index) => {
        const base = index * EXTRA_COLUMNS.length;
        for (const column of EXTRA_COLUMNS) values.push(sanitizeText(row[column] ?? null));
        return `(${EXTRA_COLUMNS.map((_, k) => `$${base + k + 1}`).join(', ')})`;
      }).join(', ');
      await client.query(
        `INSERT INTO books (${EXTRA_COLUMNS.join(', ')}) VALUES ${tuples}
         ON CONFLICT (group_id, id) DO UPDATE SET ${updates}`,
        values,
      );
    }
  });
}

export async function getBooksByIds(groupId: string, ids: number[]): Promise<BookRow[]> {
  if (ids.length === 0) return [];
  await ensureBookStore();
  return query<BookRow>(
    'SELECT * FROM book_documents WHERE group_id = $1 AND id = ANY($2::bigint[])',
    [groupId, ids],
  );
}

export async function getBook(groupId: string, id: number): Promise<BookRow | null> {
  const [row] = await getBooksByIds(groupId, [id]);
  return row ?? null;
}

/** The book behind an FTS hit, whose rowid is the only key that index can hold. */
export async function getBooksByFtsRowids(rowids: number[]): Promise<BookRow[]> {
  if (rowids.length === 0) return [];
  await ensureBookStore();
  return query<BookRow>('SELECT * FROM book_documents WHERE fts_rowid = ANY($1::bigint[])', [rowids]);
}

/**
 * The FTS rowids of every live book in one group.
 *
 * The full-text index holds no group column, so this is what scopes a match to
 * one disk inside the FTS query itself.
 */
export async function listGroupFtsRowids(groupId: string): Promise<number[]> {
  await ensureBookStore();
  const rows = await query<{ fts_rowid: string | number }>(
    'SELECT fts_rowid FROM book_documents WHERE group_id = $1 AND deleted_at IS NULL', [groupId]);
  return rows.map(row => Number(row.fts_rowid));
}

export async function getFtsRowids(groupId: string, ids: number[]): Promise<Map<number, number>> {
  if (ids.length === 0) return new Map();
  await ensureBookStore();
  const rows = await query<{ id: number; fts_rowid: number }>(
    'SELECT id, fts_rowid FROM books WHERE group_id = $1 AND id = ANY($2::bigint[])', [groupId, ids]);
  return new Map(rows.map(row => [Number(row.id), Number(row.fts_rowid)]));
}

export async function updateExtractedText(input: {
  groupId: string;
  bookId: number;
  toc: string;
  firstPages: string;
  metadataRaw: string;
  extractorVersion: string;
  contentScore: number;
}): Promise<void> {
  await ensureBookStore();
  await withTransaction(async client => {
    await client.query(
      `
        INSERT INTO book_extracted_text (group_id, book_id, toc, first_pages, metadata_raw, extracted_at, extractor_version)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (group_id, book_id) DO UPDATE SET
          toc = EXCLUDED.toc, first_pages = EXCLUDED.first_pages, metadata_raw = EXCLUDED.metadata_raw,
          extracted_at = EXCLUDED.extracted_at, extractor_version = EXCLUDED.extractor_version
      `,
      [input.groupId, input.bookId, sanitizeText(input.toc), sanitizeText(input.firstPages),
        sanitizeText(input.metadataRaw), Date.now(), input.extractorVersion]);
    await client.query(
      'UPDATE books SET content_score = $3, updated_at = $4 WHERE group_id = $1 AND id = $2',
      [input.groupId, input.bookId, input.contentScore, Date.now()]);
  });
}

export async function markBookEmbedded(
  groupId: string, bookId: number, model: string, dimensions: number, contentHash: string,
): Promise<void> {
  await ensureBookStore();
  await query(
    `UPDATE books SET embedding_hash = $3, embedding_model = $4, embedding_dimensions = $5, updated_at = $6
     WHERE group_id = $1 AND id = $2`,
    [groupId, bookId, contentHash, model, dimensions, Date.now()]);
}

export async function countBooks(groupId?: string): Promise<number> {
  await ensureBookStore();
  const rows = groupId
    ? await query<{ count: number }>('SELECT COUNT(*) AS count FROM book_documents WHERE group_id = $1 AND deleted_at IS NULL', [groupId])
    : await query<{ count: number }>('SELECT COUNT(*) AS count FROM book_documents WHERE deleted_at IS NULL');
  return Number(rows[0]?.count ?? 0);
}

export interface BookCoverageCounts {
  totalBooks: number;
  booksWithDescription: number;
  booksWithEmbeddings: number;
  booksWithExtractedText: number;
  booksWithoutAuthor: number;
  booksWithoutDescription: number;
  booksWithoutTags: number;
}

export async function getCoverageCounts(groupId?: string): Promise<BookCoverageCounts> {
  await ensureBookStore();
  const where = groupId ? 'WHERE deleted_at IS NULL AND group_id = $1' : 'WHERE deleted_at IS NULL';
  const params = groupId ? [groupId] : [];
  const [row] = await query<Record<string, string>>(
    `
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE description IS NOT NULL AND description <> '') AS with_description,
        COUNT(*) FILTER (WHERE embedding_model IS NOT NULL AND embedding_model <> '') AS with_embeddings,
        COUNT(*) FILTER (WHERE extracted_text <> '') AS with_text,
        COUNT(*) FILTER (WHERE author IS NULL OR author = '') AS without_author,
        COUNT(*) FILTER (WHERE description IS NULL OR description = '') AS without_description,
        COUNT(*) FILTER (WHERE tags_json IS NULL OR tags_json = '' OR tags_json = '[]') AS without_tags
      FROM book_documents
      ${where}
    `,
    params);
  return {
    totalBooks: Number(row?.['total'] ?? 0),
    booksWithDescription: Number(row?.['with_description'] ?? 0),
    booksWithEmbeddings: Number(row?.['with_embeddings'] ?? 0),
    booksWithExtractedText: Number(row?.['with_text'] ?? 0),
    booksWithoutAuthor: Number(row?.['without_author'] ?? 0),
    booksWithoutDescription: Number(row?.['without_description'] ?? 0),
    booksWithoutTags: Number(row?.['without_tags'] ?? 0),
  };
}

export async function listBookIds(sql: string, params: unknown[]): Promise<number[]> {
  await ensureBookStore();
  const rows = await query<{ id: number }>(sql, params);
  return rows.map(row => Number(row.id));
}

export async function countBooksWithOtherEmbeddingModel(
  activeModel: string, activeDimensions: number | null, groupId?: string,
): Promise<number> {
  await ensureBookStore();
  const conditions = [
    'embedding_model IS NOT NULL',
    "embedding_model <> ''",
    '(embedding_model <> $1 OR ($2::int IS NOT NULL AND (embedding_dimensions IS NULL OR embedding_dimensions <> $2)))',
  ];
  const params: unknown[] = [activeModel, activeDimensions];
  if (groupId) {
    params.push(groupId);
    conditions.push(`group_id = $${params.length}`);
  }
  const rows = await query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM books WHERE ${conditions.join(' AND ')}`, params);
  return Number(rows[0]?.['count'] ?? 0);
}

export async function resetStaleEmbeddingMarks(
  activeModel: string, activeDimensions: number | null, groupId?: string,
): Promise<number> {
  await ensureBookStore();
  const conditions = [
    'embedding_model IS NOT NULL',
    "embedding_model <> ''",
    '(embedding_model <> $1 OR ($2::int IS NOT NULL AND (embedding_dimensions IS NULL OR embedding_dimensions <> $2)))',
  ];
  const params: unknown[] = [activeModel, activeDimensions];
  if (groupId) {
    params.push(groupId);
    conditions.push(`group_id = $${params.length}`);
  }
  params.push(Date.now());
  const rows = await query<{ id: number }>(
    `UPDATE books SET embedding_hash = NULL, embedding_model = NULL, embedding_dimensions = NULL,
            updated_at = $${params.length}
     WHERE ${conditions.join(' AND ')} RETURNING id`,
    params);
  return rows.length;
}

export async function listBooksForDedup(groupId: string): Promise<Array<Record<string, unknown>>> {
  await ensureBookStore();
  return query<Record<string, unknown>>(
    `SELECT id, title, title_normalized, author_normalized, metadata_score, updated_at
     FROM book_documents WHERE group_id = $1 AND deleted_at IS NULL`,
    [groupId]);
}
