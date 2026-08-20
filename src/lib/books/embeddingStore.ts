import { ensureSchema, isPostgresConfigured, query } from '@/lib/pg/client';
import { createLogger } from '@/lib/logger';

const logger = createLogger('embedding-store');

/**
 * Book embeddings, stored in Postgres and searched with pgvector.
 *
 * They used to be BLOBs in SQLite, and a semantic search read every one of
 * them into the process to score it — forty thousand vectors per query, and
 * the cost grows with both the library and the model's width. Here the
 * scoring happens inside an index.
 *
 * `halfvec` rather than `vector`: at 3072 dimensions a plain vector column
 * cannot carry an HNSW index at all (the limit is 2000), while halfvec indexes
 * up to 4000 and stores each value in two bytes instead of four. The precision
 * lost is far below the noise floor of a cosine ranking.
 */

/** Fixed for the column, so a model that answers in another width is rejected. */
export const EMBEDDING_DIMENSIONS = Number(process.env['BOOK_EMBEDDINGS_DIMENSIONS'] ?? 3072);

export interface StoredEmbedding {
  bookId: number;
  model: string;
  dimensions: number;
  contentHash: string;
}

export interface EmbeddingNeighbour {
  bookId: number;
  similarity: number;
}

export function isEmbeddingStoreEnabled(): boolean {
  return isPostgresConfigured();
}

async function migrate(): Promise<void> {
  await query('CREATE EXTENSION IF NOT EXISTS vector');
  await query(`
    CREATE TABLE IF NOT EXISTS book_embeddings (
      group_id text NOT NULL,
      book_id bigint NOT NULL,
      model text NOT NULL,
      dimensions integer NOT NULL,
      content_hash text NOT NULL,
      vector halfvec(${EMBEDDING_DIMENSIONS}) NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      -- Group and id together, like everywhere else: a message id alone names
      -- a different file in every group that happens to hold it.
      PRIMARY KEY (group_id, book_id)
    )
  `);
  await query('CREATE INDEX IF NOT EXISTS idx_book_embeddings_group ON book_embeddings (group_id)');
  await query('CREATE INDEX IF NOT EXISTS idx_book_embeddings_model ON book_embeddings (model, dimensions)');
  // Cosine, because that is what the ranking uses. Built on an empty table it
  // costs nothing; pgvector fills it as rows arrive.
  await query(`
    CREATE INDEX IF NOT EXISTS idx_book_embeddings_vector
    ON book_embeddings USING hnsw (vector halfvec_cosine_ops)
  `);
  logger.info('Embedding store ready', { dimensions: EMBEDDING_DIMENSIONS });
}

export function ensureEmbeddingStore(): Promise<void> {
  return ensureSchema('embeddings', migrate);
}

/** pgvector reads vectors as a bracketed list of numbers. */
function toVectorLiteral(vector: Float32Array | number[]): string {
  return `[${Array.from(vector).join(',')}]`;
}

export async function upsertEmbedding(input: {
  bookId: number;
  groupId: string;
  model: string;
  contentHash: string;
  vector: Float32Array;
}): Promise<void> {
  if (input.vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`Embedding width mismatch: got ${input.vector.length}, column holds ${EMBEDDING_DIMENSIONS}`);
  }
  await ensureEmbeddingStore();
  await query(
    `
      INSERT INTO book_embeddings (book_id, group_id, model, dimensions, content_hash, vector, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6::halfvec, now())
      ON CONFLICT (group_id, book_id) DO UPDATE SET
        model = EXCLUDED.model,
        dimensions = EXCLUDED.dimensions,
        content_hash = EXCLUDED.content_hash,
        vector = EXCLUDED.vector,
        updated_at = now()
    `,
    [input.bookId, input.groupId, input.model, input.vector.length, input.contentHash, toVectorLiteral(input.vector)],
  );
}

/**
 * The nearest books to a query vector, already ranked. `bookIds` narrows the
 * search to an allowed set — a path ACL or a category filter — and is left out
 * when everything is visible, so the index can do its own job.
 */
export async function searchNeighbours(input: {
  vector: Float32Array;
  model: string;
  groupId?: string;
  bookIds?: number[];
  limit: number;
}): Promise<EmbeddingNeighbour[]> {
  await ensureEmbeddingStore();
  const conditions: string[] = ['model = $2'];
  const params: unknown[] = [toVectorLiteral(input.vector), input.model];

  if (input.groupId) {
    params.push(input.groupId);
    conditions.push(`group_id = $${params.length}`);
  }
  if (input.bookIds) {
    if (input.bookIds.length === 0) return [];
    params.push(input.bookIds);
    conditions.push(`book_id = ANY($${params.length}::bigint[])`);
  }
  params.push(input.limit);

  const rows = await query<{ book_id: number; similarity: number }>(
    `
      SELECT book_id, 1 - (vector <=> $1::halfvec) AS similarity
      FROM book_embeddings
      WHERE ${conditions.join(' AND ')}
      ORDER BY vector <=> $1::halfvec
      LIMIT $${params.length}
    `,
    params,
  );
  return rows.map(row => ({ bookId: Number(row.book_id), similarity: Number(row.similarity) }));
}

export async function getEmbeddingHashes(groupId: string, bookIds: number[]): Promise<Map<number, StoredEmbedding>> {
  if (bookIds.length === 0) return new Map();
  await ensureEmbeddingStore();
  const rows = await query<{ book_id: number; model: string; dimensions: number; content_hash: string }>(
    'SELECT book_id, model, dimensions, content_hash FROM book_embeddings WHERE group_id = $1 AND book_id = ANY($2::bigint[])',
    [groupId, bookIds],
  );
  return new Map(rows.map(row => [Number(row.book_id), {
    bookId: Number(row.book_id),
    model: row.model,
    dimensions: Number(row.dimensions),
    contentHash: row.content_hash,
  }]));
}

export async function countEmbeddings(groupId?: string): Promise<number> {
  await ensureEmbeddingStore();
  const rows = groupId
    ? await query<{ count: string }>('SELECT COUNT(*) AS count FROM book_embeddings WHERE group_id = $1', [groupId])
    : await query<{ count: string }>('SELECT COUNT(*) AS count FROM book_embeddings');
  return Number(rows[0]?.count ?? 0);
}

/** Rows left behind by a previous model, which no search will ever match. */
export async function countStaleEmbeddings(model: string, groupId?: string): Promise<number> {
  await ensureEmbeddingStore();
  const rows = groupId
    ? await query<{ count: string }>(
        'SELECT COUNT(*) AS count FROM book_embeddings WHERE group_id = $1 AND (model <> $2 OR dimensions <> $3)',
        [groupId, model, EMBEDDING_DIMENSIONS])
    : await query<{ count: string }>(
        'SELECT COUNT(*) AS count FROM book_embeddings WHERE model <> $1 OR dimensions <> $2',
        [model, EMBEDDING_DIMENSIONS]);
  return Number(rows[0]?.count ?? 0);
}

export async function deleteStaleEmbeddings(model: string): Promise<number> {
  await ensureEmbeddingStore();
  const rows = await query<{ book_id: number }>(
    'DELETE FROM book_embeddings WHERE model <> $1 OR dimensions <> $2 RETURNING book_id',
    [model, EMBEDDING_DIMENSIONS],
  );
  return rows.length;
}

export async function deleteEmbeddings(groupId: string, bookIds: number[]): Promise<number> {
  if (bookIds.length === 0) return 0;
  await ensureEmbeddingStore();
  const rows = await query<{ book_id: number }>(
    'DELETE FROM book_embeddings WHERE group_id = $1 AND book_id = ANY($2::bigint[]) RETURNING book_id',
    [groupId, bookIds],
  );
  return rows.length;
}
