import type { DiskIndex, DiskIndexFileItem, DiskIndexFolderItem, DiskIndexItem } from './types';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES, type BookFacets } from '@/lib/books/types';
import { query, withTransaction } from '@/lib/pg/client';
import { ensureDiskIndexSchema } from './pgSchema';

/**
 * The library index, in Postgres.
 *
 * It lived in its own SQLite file next to the search index, which meant the two
 * descriptions of the same file could not be written in one transaction — the
 * metadata mirror exists precisely because they could drift. Sharing a database
 * with `books` removes that constraint; sharing a *row* is the next step.
 *
 * Postgres notes, since the SQL is not a literal translation:
 *   - `COLLATE NOCASE` becomes `lower(...)` in ORDER BY. Postgres collations
 *     are locale objects, not per-column flags, and lower() is Unicode-aware,
 *     which is also why the hand-written `lower_u` function is gone.
 *   - `json_each(chunk_ids)` becomes `jsonb_array_elements_text`.
 *   - SQLite's `LIMIT -1` (meaning "no limit") becomes `LIMIT ALL`.
 */

const SQL_PARAM_BATCH = 500;

function inBatches<T>(items: T[], run: (batch: T[]) => Promise<void>): Promise<void[]> {
  const batches: Array<Promise<void>> = [];
  for (let i = 0; i < items.length; i += SQL_PARAM_BATCH) {
    batches.push(run(items.slice(i, i + SQL_PARAM_BATCH)));
  }
  return Promise.all(batches);
}

const ITEM_COLUMNS = [
  'id', 'group_id', 'type', 'name', 'path', 'size', 'mime_type', 'date',
  'description', 'author', 'year', 'cover_url', 'category', 'is_chunked', 'chunk_ids',
  'source_group_id', 'source_message_id', 'tags', 'is_broken',
] as const;

export function ensureDiskDb(): Promise<void> {
  return ensureDiskIndexSchema();
}

export async function isDiskDbEmpty(): Promise<boolean> {
  await ensureDiskDb();
  const rows = await query<{ count: number }>('SELECT COUNT(*) AS count FROM items');
  return Number(rows[0]?.count ?? 0) === 0;
}

export async function isGroupDbEmpty(groupId: string): Promise<boolean> {
  await ensureDiskDb();
  const rows = await query<{ count: number }>(
    'SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND deleted_at IS NULL', [groupId]);
  return Number(rows[0]?.count ?? 0) === 0;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function itemValues(groupId: string, item: DiskIndexItem): unknown[] {
  const row = serializeItem(groupId, item);
  return ITEM_COLUMNS.map(column => row[column] ?? null);
}

const ITEM_UPSERT_SET = ITEM_COLUMNS
  .filter(column => column !== 'id' && column !== 'group_id')
  .map(column => `${column} = EXCLUDED.${column}`)
  .join(', ');

export async function upsertItems(groupId: string, items: DiskIndexItem[]): Promise<void> {
  if (items.length === 0) return;
  await ensureDiskDb();
  await withTransaction(async client => {
    for (let offset = 0; offset < items.length; offset += SQL_PARAM_BATCH) {
      const chunk = items.slice(offset, offset + SQL_PARAM_BATCH);
      const values: unknown[] = [];
      const tuples = chunk.map((item, index) => {
        const base = index * ITEM_COLUMNS.length;
        values.push(...itemValues(groupId, item));
        return `(${ITEM_COLUMNS.map((_, k) => `$${base + k + 1}`).join(', ')})`;
      }).join(', ');
      await client.query(
        `INSERT INTO items (${ITEM_COLUMNS.join(', ')}) VALUES ${tuples}
         ON CONFLICT (group_id, id) DO UPDATE SET ${ITEM_UPSERT_SET}`,
        values,
      );
    }
  });
}

/** Replaces a group's rows wholesale — what a full rebuild produces. */
export async function replaceGroupItems(groupId: string, items: DiskIndexItem[]): Promise<void> {
  await ensureDiskDb();
  await withTransaction(async client => {
    await client.query('DELETE FROM items WHERE group_id = $1', [groupId]);
    for (let offset = 0; offset < items.length; offset += SQL_PARAM_BATCH) {
      const chunk = items.slice(offset, offset + SQL_PARAM_BATCH);
      const values: unknown[] = [];
      const tuples = chunk.map((item, index) => {
        const base = index * ITEM_COLUMNS.length;
        values.push(...itemValues(groupId, item));
        return `(${ITEM_COLUMNS.map((_, k) => `$${base + k + 1}`).join(', ')})`;
      }).join(', ');
      await client.query(
        `INSERT INTO items (${ITEM_COLUMNS.join(', ')}) VALUES ${tuples}
         ON CONFLICT (group_id, id) DO UPDATE SET ${ITEM_UPSERT_SET}`,
        values,
      );
    }
  });
}

/**
 * Removes rows outright, together with any chunked file that owned one of the
 * removed ids as a part — a file missing a chunk is not a file.
 */
export async function deleteItems(groupId: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await query('DELETE FROM items WHERE group_id = $1 AND id = ANY($2::bigint[])', [groupId, ids]);
  await query(
    `
      DELETE FROM items
      WHERE group_id = $1
        AND is_chunked = 1
        AND deleted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(COALESCE(chunk_ids, '[]')::jsonb) AS chunk(value)
          WHERE chunk.value::bigint = ANY($2::bigint[])
        )
    `,
    [groupId, ids],
  );
}

export async function softDeleteItems(groupId: string, ids: number[], deletedAt: number): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await query('UPDATE items SET deleted_at = $3 WHERE group_id = $1 AND id = ANY($2::bigint[])', [groupId, ids, deletedAt]);
}

export async function restoreItemsDb(groupId: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await query('UPDATE items SET deleted_at = NULL WHERE group_id = $1 AND id = ANY($2::bigint[])', [groupId, ids]);
}

export async function getTrashedItems(groupId: string): Promise<any[]> {
  await ensureDiskDb();
  return query<any>('SELECT * FROM items WHERE group_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', [groupId]);
}

/** Trash older than thirty days, removed for good. */
export async function purgeExpiredItems(groupId: string): Promise<number[]> {
  await ensureDiskDb();
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const rows = await query<{ id: number }>(
    'DELETE FROM items WHERE group_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2 RETURNING id',
    [groupId, cutoff],
  );
  return rows.map(row => Number(row.id));
}

export async function purgeItemsByIds(groupId: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await query('DELETE FROM items WHERE group_id = $1 AND id = ANY($2::bigint[])', [groupId, ids]);
}

export async function renameItem(groupId: string, id: number, newName: string): Promise<void> {
  await ensureDiskDb();
  await query('UPDATE items SET name = $3 WHERE group_id = $1 AND id = $2', [groupId, id, newName]);
}

export async function moveItems(groupId: string, ids: number[], newPath: string, newFilename: string): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await query('UPDATE items SET path = $3, name = $4 WHERE group_id = $1 AND id = ANY($2::bigint[])',
    [groupId, ids, newPath, newFilename]);
}

const METADATA_COLUMNS: Record<string, string> = {
  filename: 'name',
  author: 'author',
  year: 'year',
  description: 'description',
  coverUrl: 'cover_url',
  category: 'category',
  path: 'path',
  tags: 'tags',
  isBroken: 'is_broken',
};

/** Matches the given ids, and any chunked file that owns one of them. */
function idOrChunkMatch(idsParam: string): string {
  return `(
    id = ANY(${idsParam}::bigint[])
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(COALESCE(chunk_ids, '[]')::jsonb) AS chunk(value)
      WHERE chunk.value::bigint = ANY(${idsParam}::bigint[])
    )
  )`;
}

export async function updateFileMetadata(groupId: string, ids: number[], fields: Record<string, any>): Promise<void> {
  if (ids.length === 0) return;
  const assignments: string[] = [];
  const values: unknown[] = [groupId, ids];

  for (const [key, column] of Object.entries(METADATA_COLUMNS)) {
    if (!(key in fields)) continue;
    const value = key === 'tags'
      ? JSON.stringify(fields[key] ?? [])
      : key === 'isBroken' ? (fields[key] ? 1 : 0) : fields[key];
    values.push(value);
    assignments.push(`${column} = $${values.length}`);
  }
  if (assignments.length === 0) return;

  await ensureDiskDb();
  await query(
    `UPDATE items SET ${assignments.join(', ')}
     WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND ${idOrChunkMatch('$2')}`,
    values,
  );
}

/**
 * Writes metadata into the library index, but only where the field is still
 * empty — a slow background job must not overwrite what a person typed while
 * it was running.
 */
export async function fillEmptyFileMetadata(
  groupId: string,
  ids: number[],
  fields: { author?: string; year?: string; description?: string },
): Promise<number> {
  if (ids.length === 0) return 0;
  const assignments: string[] = [];
  const values: unknown[] = [groupId, ids];

  for (const column of ['author', 'year', 'description'] as const) {
    const value = fields[column];
    if (typeof value !== 'string' || value.trim() === '') continue;
    values.push(value);
    assignments.push(`${column} = CASE WHEN ${column} IS NULL OR ${column} = '' THEN $${values.length} ELSE ${column} END`);
  }
  if (assignments.length === 0) return 0;

  await ensureDiskDb();
  const rows = await query<{ id: number }>(
    `UPDATE items SET ${assignments.join(', ')}
     WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND ${idOrChunkMatch('$2')}
     RETURNING id`,
    values,
  );
  return rows.length;
}

export interface EnrichedItemMetadata {
  id: number;
  author: string;
  year: string;
  description: string;
}

/**
 * The author, year and description a group currently holds. A rebuild replaces
 * every row from what the messages say, so this is taken first and put back
 * afterwards — otherwise hours of extraction vanish.
 */
export async function snapshotEnrichedMetadata(groupId: string): Promise<EnrichedItemMetadata[]> {
  await ensureDiskDb();
  const rows = await query<EnrichedItemMetadata>(
    `
      SELECT id, COALESCE(author, '') AS author, COALESCE(year, '') AS year, COALESCE(description, '') AS description
      FROM items
      WHERE group_id = $1
        AND type = 'file'
        AND (
          (author IS NOT NULL AND author <> '')
          OR (year IS NOT NULL AND year <> '')
          OR (description IS NOT NULL AND description <> '')
        )
    `,
    [groupId],
  );
  return rows.map(row => ({ ...row, id: Number(row.id) }));
}

/** Puts a snapshot back, leaving alone whatever the rebuild filled in itself. */
export async function restoreEnrichedMetadata(groupId: string, snapshot: EnrichedItemMetadata[]): Promise<number> {
  if (snapshot.length === 0) return 0;
  await ensureDiskDb();
  let restored = 0;
  await withTransaction(async client => {
    for (let offset = 0; offset < snapshot.length; offset += SQL_PARAM_BATCH) {
      const chunk = snapshot.slice(offset, offset + SQL_PARAM_BATCH);
      const result = await client.query(
        `
          UPDATE items AS i
          SET author = CASE WHEN i.author IS NULL OR i.author = '' THEN s.author ELSE i.author END,
              year = CASE WHEN i.year IS NULL OR i.year = '' THEN s.year ELSE i.year END,
              description = CASE WHEN i.description IS NULL OR i.description = '' THEN s.description ELSE i.description END
          FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[]) AS s(id, author, year, description)
          WHERE i.group_id = $1 AND i.id = s.id AND i.type = 'file' AND i.deleted_at IS NULL
        `,
        [
          groupId,
          chunk.map(row => row.id),
          chunk.map(row => row.author),
          chunk.map(row => row.year),
          chunk.map(row => row.description),
        ],
      );
      restored += result.rowCount ?? 0;
    }
  });
  return restored;
}

export async function addFolderRecord(groupId: string, item: DiskIndexFolderItem): Promise<void> {
  await upsertItems(groupId, [item]);
}

export async function setDiskMeta(groupId: string, indexMessageId: number): Promise<void> {
  await ensureDiskDb();
  await query(
    `INSERT INTO disk_meta (group_id, index_message_id, updated_at) VALUES ($1, $2, $3)
     ON CONFLICT (group_id) DO UPDATE SET index_message_id = EXCLUDED.index_message_id, updated_at = EXCLUDED.updated_at`,
    [groupId, indexMessageId, Date.now()],
  );
}

export async function getDiskMeta(groupId: string): Promise<{ indexMessageId: number } | null> {
  await ensureDiskDb();
  const rows = await query<{ index_message_id: number }>(
    'SELECT index_message_id FROM disk_meta WHERE group_id = $1', [groupId]);
  const row = rows[0];
  return row ? { indexMessageId: Number(row.index_message_id) } : null;
}

// ---------------------------------------------------------------------------
// Favorites
// ---------------------------------------------------------------------------

export async function addFavorite(groupId: string, itemId: number, username = 'admin'): Promise<void> {
  await ensureDiskDb();
  await query(
    `INSERT INTO favorites (group_id, item_id, username, added_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [groupId, itemId, username, Date.now()],
  );
}

export async function removeFavorite(groupId: string, itemId: number, username = 'admin'): Promise<void> {
  await ensureDiskDb();
  await query('DELETE FROM favorites WHERE group_id = $1 AND item_id = $2 AND username = $3', [groupId, itemId, username]);
}

export async function getFavoriteIds(groupId: string, username = 'admin'): Promise<number[]> {
  await ensureDiskDb();
  const rows = await query<{ item_id: number }>(
    'SELECT item_id FROM favorites WHERE group_id = $1 AND username = $2 ORDER BY added_at DESC', [groupId, username]);
  return rows.map(row => Number(row.item_id));
}

export async function getFavoriteItems(groupId: string, username = 'admin'): Promise<any[]> {
  await ensureDiskDb();
  return query<any>(
    `
      SELECT i.* FROM items i
      INNER JOIN favorites f ON f.group_id = i.group_id AND f.item_id = i.id
      WHERE i.group_id = $1 AND i.deleted_at IS NULL AND f.username = $2
      ORDER BY f.added_at DESC
    `,
    [groupId, username],
  );
}

// ---------------------------------------------------------------------------
// Browsing
//
// The drive and the library used to be served by building a group's entire
// index in memory on every request. These queries answer with the one page
// actually on screen, whatever the group's size.
// ---------------------------------------------------------------------------

export async function countLiveFiles(groupId: string): Promise<number> {
  await ensureDiskDb();
  const rows = await query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL`, [groupId]);
  return Number(rows[0]?.count ?? 0);
}

export async function getLiveChildCount(groupId: string, folderPath: string): Promise<number> {
  await ensureDiskDb();
  const like = folderPath.endsWith('/') ? `${folderPath}%` : `${folderPath}/%`;
  const rows = await query<{ count: number }>(
    'SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND deleted_at IS NULL AND (path = $2 OR path LIKE $3)',
    [groupId, folderPath, like]);
  return Number(rows[0]?.count ?? 0);
}

export async function getLiveChildIds(groupId: string, folderPath: string): Promise<number[]> {
  await ensureDiskDb();
  const like = folderPath.endsWith('/') ? `${folderPath}%` : `${folderPath}/%`;
  const rows = await query<{ id: number }>(
    'SELECT id FROM items WHERE group_id = $1 AND deleted_at IS NULL AND (path = $2 OR path LIKE $3)',
    [groupId, folderPath, like]);
  return rows.map(row => Number(row.id));
}

export async function getItemsByIds(
  groupId: string,
  ids: number[],
): Promise<Array<{ id: number; type: string; name: string; path: string }>> {
  if (ids.length === 0) return [];
  await ensureDiskDb();
  const rows = await query<{ id: number; type: string; name: string; path: string }>(
    `SELECT id, type, name, path FROM items WHERE group_id = $1 AND id = ANY($2::bigint[]) AND deleted_at IS NULL`,
    [groupId, ids]);
  return rows.map(row => ({ ...row, id: Number(row.id) }));
}

export async function getGroupTotals(groupId: string): Promise<{ totalCount: number; totalFileCount: number; totalSize: number }> {
  await ensureDiskDb();
  const rows = await query<{ totalcount: number; totalfilecount: number; totalsize: number }>(
    `
      SELECT
        COUNT(*) AS totalCount,
        COUNT(*) FILTER (WHERE type = 'file') AS totalFileCount,
        COALESCE(SUM(CASE WHEN type = 'file' THEN COALESCE(size, 0) ELSE 0 END), 0) AS totalSize
      FROM items
      WHERE group_id = $1 AND deleted_at IS NULL
    `,
    [groupId]);
  const row = rows[0];
  return {
    totalCount: Number(row?.totalcount ?? 0),
    totalFileCount: Number(row?.totalfilecount ?? 0),
    totalSize: Number(row?.totalsize ?? 0),
  };
}

export async function countFolderItems(groupId: string, path: string): Promise<number> {
  await ensureDiskDb();
  const rows = await query<{ count: number }>(
    'SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND deleted_at IS NULL AND path = $2', [groupId, path]);
  return Number(rows[0]?.count ?? 0);
}

/**
 * One page of a folder's direct children, folders first then files, each block
 * by name. The order is total, so paging cannot skip or repeat an item.
 */
export async function listFolderItems(
  groupId: string,
  path: string,
  options: { limit?: number; offset?: number } = {},
): Promise<DiskIndexItem[]> {
  await ensureDiskDb();
  const { limit, offset = 0 } = options;
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 AND deleted_at IS NULL AND path = $2
      ORDER BY (type = 'folder') DESC, lower(name) ASC, id ASC
      LIMIT ${limit && limit > 0 ? '$3' : 'ALL'} OFFSET ${limit && limit > 0 ? '$4' : '$3'}
    `,
    limit && limit > 0 ? [groupId, path, limit, offset] : [groupId, path, offset]);
  return rows.map(deserializeRow);
}

/**
 * File count and byte total for the given folders, counting everything nested
 * beneath each one.
 *
 * The children bound is `[folder || '/', folder || '0')`: '/' is 0x2F and '0'
 * is 0x30, so the range holds exactly the paths starting with `folder || '/'`.
 * Widening it to start at the folder itself would be wrong — a sibling like
 * `/Book/Бизнес и деньги` sorts inside `['/Book/Бизнес', '/Book/Бизнес0')` and
 * would be counted as a child of `/Book/Бизнес`.
 */
export async function getFolderStats(
  groupId: string,
  folderPaths: string[],
): Promise<Map<string, { fileCount: number; folderSize: number }>> {
  const stats = new Map<string, { fileCount: number; folderSize: number }>();
  if (folderPaths.length === 0) return stats;
  await ensureDiskDb();

  const rows = await query<{ folder: string; filecount: number; foldersize: number }>(
    `
      SELECT f.folder AS folder,
             COUNT(i.id) AS fileCount,
             COALESCE(SUM(COALESCE(i.size, 0)), 0) AS folderSize
      FROM unnest($2::text[]) AS f(folder)
      LEFT JOIN items i
        ON i.group_id = $1
       AND i.type = 'file'
       AND i.deleted_at IS NULL
       AND (i.path = f.folder OR (i.path >= f.folder || '/' AND i.path < f.folder || '0'))
      GROUP BY f.folder
    `,
    [groupId, folderPaths]);

  for (const folderPath of folderPaths) stats.set(folderPath, { fileCount: 0, folderSize: 0 });
  for (const row of rows) {
    stats.set(row.folder, { fileCount: Number(row.filecount), folderSize: Number(row.foldersize) });
  }
  return stats;
}

export async function countGroupFiles(groupId: string): Promise<number> {
  return countLiveFiles(groupId);
}

export async function listGroupFiles(
  groupId: string,
  options: { limit?: number; offset?: number } = {},
): Promise<DiskIndexFileItem[]> {
  await ensureDiskDb();
  const { limit, offset = 0 } = options;
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL
      ORDER BY lower(path) ASC, lower(name) ASC, id ASC
      LIMIT ${limit && limit > 0 ? '$2' : 'ALL'} OFFSET ${limit && limit > 0 ? '$3' : '$2'}
    `,
    limit && limit > 0 ? [groupId, limit, offset] : [groupId, offset]);
  return rows.map(deserializeRow).filter((item): item is DiskIndexFileItem => item.type === 'file');
}

/** Every live item in a group. Only for callers that genuinely need them all. */
export async function listGroupItems(groupId: string): Promise<DiskIndexItem[]> {
  await ensureDiskDb();
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 AND deleted_at IS NULL
      ORDER BY (type = 'folder') DESC, lower(name) ASC, id ASC
    `,
    [groupId]);
  return rows.map(deserializeRow);
}

export async function listAllPaths(groupId: string): Promise<string[]> {
  await ensureDiskDb();
  const rows = await query<{ full_path: string }>(
    `
      SELECT DISTINCT CASE WHEN path = '/' THEN '/' || name ELSE path || '/' || name END AS full_path
      FROM items
      WHERE group_id = $1 AND deleted_at IS NULL AND type = 'folder'
    `,
    [groupId]);
  return ['/', ...rows.map(row => row.full_path)];
}

export async function getItemById(groupId: string, id: number): Promise<DiskIndexItem | null> {
  await ensureDiskDb();
  const rows = await query<any>(
    'SELECT * FROM items WHERE group_id = $1 AND id = $2 AND deleted_at IS NULL', [groupId, id]);
  return rows[0] ? deserializeRow(rows[0]) : null;
}

/** Finds a file by its own id or by the id of any chunk it is made of. */
export async function getFileByAnyId(groupId: string, id: number): Promise<DiskIndexItem | null> {
  await ensureDiskDb();
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 AND deleted_at IS NULL AND (
        id = $2
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(COALESCE(chunk_ids, '[]')::jsonb) AS chunk(value)
          WHERE chunk.value::bigint = $2
        )
      )
      LIMIT 1
    `,
    [groupId, id]);
  return rows[0] ? deserializeRow(rows[0]) : null;
}

// ---------------------------------------------------------------------------
// Library
//
// The books page used to pull every row of a group into the browser and filter,
// sort and page it there. These queries do that work in the database, so a
// screen costs one query for its fifty rows plus two aggregates.
// ---------------------------------------------------------------------------

export type BookSortField = 'title' | 'author' | 'year' | 'date' | 'size';

export interface BookQuery {
  /** Category id, `uncategorized`, or `all`/omitted for every category. */
  category?: string;
  /** Substring match over filename, author, description, year and tags. */
  search?: string;
  sortBy?: BookSortField;
  sortOrder?: 'asc' | 'desc';
  /** Omit or pass 0 for every match — the ACL path needs the whole set. */
  limit?: number;
  offset?: number;
}

/**
 * Identifies a book row by mime type, falling back to the filename extension.
 * Both lists are our own constants, but they are checked before interpolation
 * so that editing one cannot turn it into SQL.
 */
const BOOK_FILTER_SQL = (() => {
  const mimes = BOOK_MIME_TYPES.filter(mime => /^[a-z0-9.+/-]+$/i.test(mime));
  const extensions = BOOK_EXTENSIONS.filter(ext => /^[a-z0-9]+$/i.test(ext));
  const byMime = `mime_type IN (${mimes.map(mime => `'${mime}'`).join(', ')})`;
  const byExtension = extensions.map(ext => `lower(name) LIKE '%.${ext}'`).join(' OR ');
  return `(${byMime} OR ${byExtension})`;
})();

const BOOK_CATEGORY_SQL = `COALESCE(NULLIF(category, ''), 'uncategorized')`;
const BOOK_SEARCH_COLUMNS = ['name', 'author', 'description', 'year', 'tags'];

const BOOK_SORT_SQL: Record<BookSortField, (direction: 'ASC' | 'DESC') => string> = {
  title:  direction => `lower(name) ${direction}, id ASC`,
  author: direction => `lower(COALESCE(author, '')) ${direction}, lower(name) ASC, id ASC`,
  year:   direction => `NULLIF(regexp_replace(COALESCE(year, ''), '\\D', '', 'g'), '')::bigint ${direction} NULLS LAST, lower(name) ASC, id ASC`,
  date:   direction => `COALESCE(date, 0) ${direction}, id ${direction}`,
  size:   direction => `COALESCE(size, 0) ${direction}, lower(name) ASC, id ASC`,
};

function bookWhere(groupId: string, queryInput: BookQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = [groupId];
  let sql = `group_id = $1 AND type = 'file' AND deleted_at IS NULL AND ${BOOK_FILTER_SQL}`;

  if (queryInput.category && queryInput.category !== 'all') {
    params.push(queryInput.category);
    sql += ` AND ${BOOK_CATEGORY_SQL} = $${params.length}`;
  }

  const search = queryInput.search?.trim();
  if (search) {
    params.push(`%${search}%`);
    const placeholder = `$${params.length}`;
    // ILIKE rather than a hand-rolled lower(): Postgres folds case for
    // non-ASCII too, which is what the custom SQLite function existed for.
    sql += ` AND (${BOOK_SEARCH_COLUMNS.map(column => `COALESCE(${column}, '') ILIKE ${placeholder}`).join(' OR ')})`;
  }

  return { sql, params };
}

function bookOrderBy(queryInput: BookQuery): string {
  const direction = queryInput.sortOrder === 'desc' ? 'DESC' : 'ASC';
  const field: BookSortField = queryInput.sortBy && queryInput.sortBy in BOOK_SORT_SQL ? queryInput.sortBy : 'title';
  return BOOK_SORT_SQL[field](direction);
}

export async function listBooks(groupId: string, queryInput: BookQuery = {}): Promise<DiskIndexFileItem[]> {
  await ensureDiskDb();
  const { sql, params } = bookWhere(groupId, queryInput);
  const hasLimit = Boolean(queryInput.limit && queryInput.limit > 0);
  if (hasLimit) params.push(queryInput.limit);
  const limitClause = hasLimit ? `LIMIT $${params.length}` : 'LIMIT ALL';
  params.push(queryInput.offset ?? 0);

  const rows = await query<any>(
    `SELECT * FROM items WHERE ${sql} ORDER BY ${bookOrderBy(queryInput)} ${limitClause} OFFSET $${params.length}`,
    params);
  return rows.map(deserializeRow).filter((item): item is DiskIndexFileItem => item.type === 'file');
}

/** Specific books by id — lets a link carry one book, whatever page it is on. */
export async function listBooksByIds(groupId: string, ids: number[]): Promise<DiskIndexFileItem[]> {
  if (ids.length === 0) return [];
  await ensureDiskDb();
  const rows = await query<any>(
    `SELECT * FROM items WHERE group_id = $1 AND id = ANY($2::bigint[]) AND type = 'file' AND deleted_at IS NULL`,
    [groupId, ids]);
  return rows.map(deserializeRow).filter((item): item is DiskIndexFileItem => item.type === 'file');
}

export async function countBooks(groupId: string, queryInput: BookQuery = {}): Promise<number> {
  await ensureDiskDb();
  const { sql, params } = bookWhere(groupId, queryInput);
  const rows = await query<{ count: number }>(`SELECT COUNT(*) AS count FROM items WHERE ${sql}`, params);
  return Number(rows[0]?.count ?? 0);
}

/**
 * Counters for the category sidebar and the header line. Deliberately over the
 * whole library rather than the current query.
 */
export async function getBookFacets(groupId: string): Promise<BookFacets> {
  await ensureDiskDb();
  const { sql, params } = bookWhere(groupId, {});

  const totals = await query<{ total: number; totalsize: number; authorcount: number }>(
    `
      SELECT COUNT(*) AS total,
             COALESCE(SUM(COALESCE(size, 0)), 0) AS totalSize,
             COUNT(DISTINCT NULLIF(author, '')) AS authorCount
      FROM items WHERE ${sql}
    `,
    params);
  const rows = await query<{ category: string; count: number }>(
    `SELECT ${BOOK_CATEGORY_SQL} AS category, COUNT(*) AS count FROM items WHERE ${sql} GROUP BY category`,
    params);

  const categories: Record<string, number> = {};
  for (const row of rows) categories[row.category] = Number(row.count);
  return {
    total: Number(totals[0]?.total ?? 0),
    totalSize: Number(totals[0]?.totalsize ?? 0),
    authorCount: Number(totals[0]?.authorcount ?? 0),
    categories,
  };
}

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------

/**
 * Source files that no target group holds yet.
 *
 * Written as two EXISTS branches rather than a join with an OR: the OR form
 * leaves the planner unable to use either index, and matching forty thousand
 * files then takes minutes. Deliberately says nothing about metadata — drift is
 * `getBackupMetadataDriftItems`' business, and treating it as "missing" here
 * used to re-upload the same file on every run, forever.
 */
export async function getBackupCandidateItems(
  sourceGroupId: string,
  targetGroupIds: string[],
): Promise<DiskIndexFileItem[]> {
  if (targetGroupIds.length === 0) return [];
  await ensureDiskDb();

  const rows = await query<any>(
    `
      SELECT s.*
      FROM items s
      WHERE s.group_id = $1 AND s.type = 'file' AND s.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM items t
          WHERE t.group_id = ANY($2::text[]) AND t.type = 'file' AND t.deleted_at IS NULL
            AND t.source_group_id = $1 AND t.source_message_id = s.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM items t
          WHERE t.group_id = ANY($2::text[]) AND t.type = 'file' AND t.deleted_at IS NULL
            AND t.path = s.path AND t.name = s.name
            AND COALESCE(t.size, 0) = COALESCE(s.size, 0)
            AND COALESCE(t.mime_type, '') = COALESCE(s.mime_type, '')
        )
      ORDER BY s.path ASC, s.date ASC, s.id ASC
    `,
    [sourceGroupId, targetGroupIds]);

  return rows.map(deserializeRow).filter((item): item is DiskIndexFileItem => item.type === 'file');
}

/** One source file whose copy exists but carries stale metadata. */
export interface BackupMetadataDrift {
  targetGroupId: string;
  source: DiskIndexFileItem;
  target: DiskIndexFileItem;
}

const DRIFT_PREDICATE = `
  COALESCE(t.name, '') <> COALESCE(s.name, '')
  OR COALESCE(t.path, '') <> COALESCE(s.path, '')
  OR COALESCE(t.description, '') <> COALESCE(s.description, '')
  OR COALESCE(t.author, '') <> COALESCE(s.author, '')
  OR COALESCE(t.year, '') <> COALESCE(s.year, '')
  OR COALESCE(t.cover_url, '') <> COALESCE(s.cover_url, '')
  OR COALESCE(t.category, '') <> COALESCE(s.category, '')
  OR COALESCE(t.tags, '[]') <> COALESCE(s.tags, '[]')
  OR COALESCE(t.is_broken, 0) <> COALESCE(s.is_broken, 0)
`;

/**
 * Copies already present in a target whose descriptive fields have drifted from
 * the source. These need a metadata sync, never a re-upload — the bytes in
 * Telegram are already correct.
 */
export async function getBackupMetadataDriftItems(
  sourceGroupId: string,
  targetGroupIds: string[],
): Promise<BackupMetadataDrift[]> {
  if (targetGroupIds.length === 0) return [];
  await ensureDiskDb();
  const drift: BackupMetadataDrift[] = [];

  for (const targetGroupId of targetGroupIds) {
    // The identity branch cannot report a name or path drift — matching on
    // those and then requiring them to differ is a contradiction — so a renamed
    // copy is only ever found through the backup link, which is correct.
    const rows = await query<any>(
      `
        SELECT DISTINCT ON (s.id, t.id)
               to_jsonb(s) AS source, to_jsonb(t) AS target
        FROM items s
        JOIN items t
          ON t.group_id = $2 AND t.type = 'file' AND t.deleted_at IS NULL
         AND (
           (t.source_group_id = $1 AND t.source_message_id = s.id)
           OR (
             t.path = s.path AND t.name = s.name
             AND COALESCE(t.size, 0) = COALESCE(s.size, 0)
             AND COALESCE(t.mime_type, '') = COALESCE(s.mime_type, '')
           )
         )
        WHERE s.group_id = $1 AND s.type = 'file' AND s.deleted_at IS NULL
          AND (${DRIFT_PREDICATE})
      `,
      [sourceGroupId, targetGroupId]);

    for (const row of rows) {
      const source = deserializeRow(row.source);
      const target = deserializeRow(row.target);
      if (source.type !== 'file' || target.type !== 'file') continue;
      drift.push({ targetGroupId, source, target });
    }
  }

  return drift;
}

export async function findBackupTargetItem(
  sourceGroupId: string,
  targetGroupId: string,
  source: Pick<DiskIndexFileItem, 'id' | 'filename' | 'path' | 'size' | 'mimeType'>,
): Promise<DiskIndexFileItem | null> {
  await ensureDiskDb();
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $2
        AND type = 'file'
        AND deleted_at IS NULL
        AND (
          (source_group_id = $1 AND source_message_id = $3)
          OR (path = $4 AND name = $5 AND COALESCE(size, 0) = $6 AND COALESCE(mime_type, '') = $7)
        )
      ORDER BY CASE WHEN source_group_id = $1 AND source_message_id = $3 THEN 0 ELSE 1 END
      LIMIT 1
    `,
    [sourceGroupId, targetGroupId, source.id, source.path, source.filename, source.size ?? 0, source.mimeType ?? '']);

  if (!rows[0]) return null;
  const item = deserializeRow(rows[0]);
  return item.type === 'file' ? item : null;
}

// ---------------------------------------------------------------------------
// Chunked uploads recovered during a rebuild
// ---------------------------------------------------------------------------

export async function insertRebuildChunk(groupId: string, chunk: {
  uploadId: string;
  chunkIndex: number;
  msgId: number;
  filename: string;
  path: string;
  size: number;
  mimeType: string;
  date: number;
  description?: string;
  author?: string;
  year?: string;
  coverUrl?: string;
  category?: string;
  tags?: string[];
  isBroken?: boolean;
}): Promise<void> {
  await ensureDiskDb();
  await query(
    `
      INSERT INTO rebuild_chunks (
        group_id, upload_id, chunk_index, msg_id, filename, path, size, mime_type, date,
        description, author, year, cover_url, category, tags, is_broken
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      ON CONFLICT (group_id, upload_id, chunk_index) DO UPDATE SET
        msg_id = EXCLUDED.msg_id, filename = EXCLUDED.filename, path = EXCLUDED.path,
        size = EXCLUDED.size, mime_type = EXCLUDED.mime_type, date = EXCLUDED.date,
        description = EXCLUDED.description, author = EXCLUDED.author, year = EXCLUDED.year,
        cover_url = EXCLUDED.cover_url, category = EXCLUDED.category, tags = EXCLUDED.tags,
        is_broken = EXCLUDED.is_broken
    `,
    [
      groupId, chunk.uploadId, chunk.chunkIndex, chunk.msgId, chunk.filename, chunk.path,
      chunk.size, chunk.mimeType, chunk.date, chunk.description ?? null, chunk.author ?? null,
      chunk.year ?? null, chunk.coverUrl ?? null, chunk.category ?? null,
      chunk.tags ? JSON.stringify(chunk.tags) : null, chunk.isBroken ? 1 : 0,
    ]);
}

/** Turns the collected parts into one chunked file per upload. */
export async function processRebuildChunks(groupId: string): Promise<void> {
  await ensureDiskDb();
  await withTransaction(async client => {
    await client.query(
      `
        INSERT INTO items (
          id, group_id, type, name, path, size, mime_type, date,
          description, author, year, cover_url, category, is_chunked, chunk_ids,
          source_group_id, source_message_id, tags, is_broken
        )
        SELECT
          first.msg_id, $1, 'file', first.filename, first.path, first.size, first.mime_type, first.date,
          first.description, first.author, first.year, first.cover_url, first.category, 1,
          to_jsonb(parts.chunk_ids)::text,
          NULL, NULL, first.tags, first.is_broken
        FROM (
          SELECT upload_id, array_agg(msg_id ORDER BY chunk_index) AS chunk_ids
          FROM rebuild_chunks WHERE group_id = $1 GROUP BY upload_id
        ) parts
        JOIN LATERAL (
          SELECT * FROM rebuild_chunks
          WHERE group_id = $1 AND upload_id = parts.upload_id
          ORDER BY chunk_index ASC LIMIT 1
        ) first ON true
        ON CONFLICT (group_id, id) DO UPDATE SET
          name = EXCLUDED.name, path = EXCLUDED.path, size = EXCLUDED.size,
          mime_type = EXCLUDED.mime_type, date = EXCLUDED.date, description = EXCLUDED.description,
          author = EXCLUDED.author, year = EXCLUDED.year, cover_url = EXCLUDED.cover_url,
          category = EXCLUDED.category, is_chunked = EXCLUDED.is_chunked,
          chunk_ids = EXCLUDED.chunk_ids, tags = EXCLUDED.tags, is_broken = EXCLUDED.is_broken
      `,
      [groupId]);
    await client.query('DELETE FROM rebuild_chunks WHERE group_id = $1', [groupId]);
  });
}

// ---------------------------------------------------------------------------
// Shape helpers — pure, and unchanged by the move
// ---------------------------------------------------------------------------

function normalizeFolderPath(pathValue: string): string {
  if (!pathValue || pathValue === '/') return '/';
  const trimmed = pathValue.replace(/\/+$/, '');
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function getFolderFullPath(folder: DiskIndexFolderItem): string {
  const parent = normalizeFolderPath(folder.path);
  return parent === '/' ? `/${folder.name}` : `${parent}/${folder.name}`;
}

function makeVirtualFolderId(groupId: string, fullPath: string): number {
  const key = `${groupId}:${normalizeFolderPath(fullPath)}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (Math.imul(31, hash) + key.charCodeAt(i)) | 0;
  }
  return -Math.abs(hash || 1);
}

function ensureFolderPath(groupId: string, items: DiskIndex['items'], fullPath: string, existingFolders: Set<string>): void {
  const parts = normalizeFolderPath(fullPath).split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const folderName = parts[i];
    if (!folderName) continue;

    const parentPath = i === 0 ? '/' : `/${parts.slice(0, i).join('/')}`;
    const folderPath = parentPath === '/' ? `/${folderName}` : `${parentPath}/${folderName}`;
    if (!items[parentPath]) items[parentPath] = [];
    if (!items[folderPath]) items[folderPath] = [];
    if (existingFolders.has(folderPath)) continue;

    const parentBucket = items[parentPath];
    if (!parentBucket) continue;
    parentBucket.push({
      id: makeVirtualFolderId(groupId, folderPath),
      type: 'folder',
      name: folderName,
      path: parentPath,
      date: 0,
    });
    existingFolders.add(folderPath);
  }
}

function synthesizeMissingFolders(groupId: string, items: DiskIndex['items']): void {
  const existingFolders = new Set<string>();
  const folderPathsToEnsure = new Set<string>();

  for (const bucket of Object.values(items)) {
    for (const item of bucket) {
      if (item.type === 'folder') {
        const fullPath = getFolderFullPath(item);
        existingFolders.add(fullPath);
        folderPathsToEnsure.add(fullPath);
      } else if (item.path && item.path !== '/') {
        folderPathsToEnsure.add(item.path);
      }
    }
  }

  for (const pathValue of Object.keys(items)) {
    if (pathValue !== '/') folderPathsToEnsure.add(pathValue);
  }

  for (const folderPath of folderPathsToEnsure) {
    ensureFolderPath(groupId, items, folderPath, existingFolders);
  }
}

export function rowsToDiskIndex(groupId: string, rows: Array<any>, indexMessageId = 0): DiskIndex {
  const items: DiskIndex['items'] = { '/': [] };

  for (const row of rows) {
    if (row.deleted_at != null) continue;
    const item = deserializeRow(row);
    const bucketPath = normalizeFolderPath(item.path);
    if (!items[bucketPath]) items[bucketPath] = [];
    const bucket = items[bucketPath];
    if (bucket) {
      bucket.push(item);
    }
  }

  synthesizeMissingFolders(groupId, items);

  return {
    version: 1,
    updatedAt: Date.now(),
    indexMessageId,
    items,
  };
}

export function diskIndexToRows(_groupId: string, index: DiskIndex): DiskIndexItem[] {
  const rows: DiskIndexItem[] = [];
  for (const bucket of Object.values(index.items)) {
    for (const item of bucket) rows.push(item);
  }
  return rows;
}

function serializeItem(groupId: string, item: DiskIndexItem): Record<string, any> {
  if (item.type === 'folder') {
    return {
      id: item.id,
      groupId,
      type: item.type,
      name: item.name,
      path: item.path,
      size: null,
      mimeType: null,
      date: item.date,
      description: null,
      author: null,
      year: null,
      coverUrl: null,
      category: null,
      isChunked: 0,
      chunkIds: null,
      source_group_id: null,
      source_message_id: null,
      tags: null,
      isBroken: 0,
    };
  }

  return {
    id: item.id,
    groupId,
    type: item.type,
    name: item.filename,
    path: item.path,
    size: item.size,
    mimeType: item.mimeType,
    date: item.date,
    description: item.description ?? null,
    author: item.author ?? null,
    year: item.year ?? null,
    coverUrl: item.coverUrl ?? null,
    category: item.category ?? null,
    isChunked: item.isChunked ? 1 : 0,
    chunkIds: item.chunkIds ? JSON.stringify(item.chunkIds) : null,
    source_group_id: item.sourceGroupId ?? null,
    source_message_id: item.sourceMessageId ?? null,
    tags: item.tags?.length ? JSON.stringify(item.tags) : null,
    isBroken: item.isBroken ? 1 : 0,
  };
}

function deserializeRow(row: any): DiskIndexItem {
  if (row.type === 'folder') {
    return {
      id: row.id,
      type: 'folder',
      name: row.name,
      path: row.path,
      date: row.date,
    };
  }

  const fileItem: DiskIndexItem = {
    id: row.id,
    type: 'file',
    filename: row.name,
    size: row.size ?? 0,
    mimeType: row.mime_type ?? 'application/octet-stream',
    date: row.date,
    path: row.path,
    description: row.description ?? undefined,
    author: row.author ?? undefined,
    year: row.year ?? undefined,
    coverUrl: row.cover_url ?? undefined,
    category: row.category ?? undefined,
    isBroken: Boolean(row.is_broken),
    isChunked: Boolean(row.is_chunked),
    chunkIds: row.chunk_ids ? JSON.parse(row.chunk_ids) : undefined,
    sourceGroupId: row.source_group_id ?? undefined,
    sourceMessageId: row.source_message_id ?? undefined,
  };
  const tags = parseTags(row.tags);
  if (tags) fileItem.tags = tags;
  return fileItem;
}

function parseTags(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      const tags = parsed.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '');
      return tags.length ? tags : undefined;
    }
  } catch {}
  const tags = value.split(',').map(tag => tag.trim()).filter(Boolean);
  return tags.length ? tags : undefined;
}


/**
 * The raw item rows the book indexer reads to build its own documents.
 *
 * It used to reach for the SQLite handle and write its own query; keeping the
 * access here means the search index does not have to know how the library
 * index is stored.
 */
export async function listDiskFileRows(groupId: string, ids?: number[]): Promise<any[]> {
  await ensureDiskDb();
  const columns = `id, group_id, name, path, size, mime_type, description, author, year,
                   cover_url, category, is_chunked, chunk_ids, tags, deleted_at`;
  return ids
    ? query<any>(
        `SELECT ${columns} FROM items
         WHERE group_id = $1 AND id = ANY($2::bigint[]) AND type = 'file' AND deleted_at IS NULL
         ORDER BY id`,
        [groupId, ids])
    : query<any>(
        `SELECT ${columns} FROM items WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL ORDER BY id`,
        [groupId]);
}

/** Every row a group holds, deleted ones included — what a snapshot needs. */
export async function listAllGroupRows(groupId: string): Promise<any[]> {
  await ensureDiskDb();
  return query<any>('SELECT * FROM items WHERE group_id = $1 ORDER BY path, date, id', [groupId]);
}

/** Replaces one group's rows from a snapshot, or merges when the snapshot is
 *  behind: a copy holding fewer live rows than we do predates work that only
 *  exists here, and replacing wholesale would throw that work away. */
export async function restoreGroupSnapshot(
  groupId: string,
  rows: any[],
  favorites: any[],
): Promise<{ merged: boolean; localCount: number; remoteCount: number }> {
  await ensureDiskDb();
  const localRows = await query<{ count: number }>(
    'SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND deleted_at IS NULL', [groupId]);
  const localCount = Number(localRows[0]?.count ?? 0);
  const remoteCount = rows.filter(row => row['deleted_at'] == null).length;
  const merged = remoteCount < localCount;

  await withTransaction(async client => {
    if (!merged) await client.query('DELETE FROM items WHERE group_id = $1', [groupId]);

    for (let offset = 0; offset < rows.length; offset += SQL_PARAM_BATCH) {
      const chunk = rows.slice(offset, offset + SQL_PARAM_BATCH);
      const values: unknown[] = [];
      const columns = [...ITEM_COLUMNS, 'deleted_at'];
      const tuples = chunk.map((row, index) => {
        const base = index * columns.length;
        for (const column of columns) values.push(column === 'group_id' ? groupId : row[column] ?? null);
        return `(${columns.map((_, k) => `$${base + k + 1}`).join(', ')})`;
      }).join(', ');
      await client.query(
        `INSERT INTO items (${columns.join(', ')}) VALUES ${tuples} ON CONFLICT (group_id, id) DO NOTHING`,
        values);
    }

    await client.query('DELETE FROM favorites WHERE group_id = $1', [groupId]);
    for (const favorite of favorites) {
      await client.query(
        `INSERT INTO favorites (group_id, item_id, username, added_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [groupId, favorite['item_id'], favorite['username'] ?? 'admin', favorite['added_at'] ?? Date.now()]);
    }
  });

  return { merged, localCount, remoteCount };
}

/** A group's favorites, for a snapshot. */
export async function listGroupFavorites(groupId: string): Promise<any[]> {
  await ensureDiskDb();
  return query<any>('SELECT * FROM favorites WHERE group_id = $1', [groupId]);
}

/** Empties a group before a full rebuild refills it. */
export async function clearGroupRows(groupId: string): Promise<void> {
  await ensureDiskDb();
  await withTransaction(async client => {
    await client.query('DELETE FROM items WHERE group_id = $1', [groupId]);
    await client.query('DELETE FROM rebuild_chunks WHERE group_id = $1', [groupId]);
  });
}

/** Forgets a group entirely — its rows and the pointer to its backup. */
export async function resetGroupIndex(groupId: string): Promise<void> {
  await ensureDiskDb();
  await withTransaction(async client => {
    await client.query('DELETE FROM items WHERE group_id = $1', [groupId]);
    await client.query('DELETE FROM disk_meta WHERE group_id = $1', [groupId]);
  });
}
