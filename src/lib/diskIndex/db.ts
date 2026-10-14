import type { DiskIndex, DiskIndexFileItem, DiskIndexFolderItem, DiskIndexItem } from './types';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES, type BookFacets } from '@/lib/books/types';
import type { PoolClient, QueryResultRow } from 'pg';
import { query, withTransaction } from '@/lib/pg/client';
import { createLogger } from '@/lib/logger';
import {
  CHUNK_IDS_JSONB_SQL,
  ensureDiskIndexSchema,
  SYNC_VIRTUAL_FOLDER_SEQUENCE_SQL,
  VIRTUAL_FOLDER_ID_SEQUENCE,
  VIRTUAL_FOLDER_ID_START,
} from './pgSchema';
import { ownerFromPath, USER_HOME_ROOT } from '@/lib/userspace/paths';

const logger = createLogger('disk-index-db');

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
 *   - `json_each(chunk_ids)` becomes a jsonb containment test (`@>`), which
 *     idx_items_chunk_ids can answer; see chunkIdsContain.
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
  'source_group_id', 'source_message_id', 'tags', 'is_broken', 'owner_username',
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

/**
 * Values in `ITEM_COLUMNS` order.
 *
 * The lookup is by column name, so `serializeItem` has to key its result by the
 * *column* name and not by the camelCase field name it came from. A mismatch is
 * silent — the column simply arrives as NULL — which is how `group_id`,
 * `mime_type`, `cover_url`, `is_chunked`, `chunk_ids` and `is_broken` were lost
 * for a while after the move to Postgres.
 */
function itemValues(groupId: string, item: DiskIndexItem): unknown[] {
  const row = serializeItem(groupId, item);
  return ITEM_COLUMNS.map(column => row[column] ?? null);
}

const ITEM_UPSERT_SET = ITEM_COLUMNS
  .filter(column => column !== 'id' && column !== 'group_id')
  .map(column => `${column} = EXCLUDED.${column}`)
  .join(', ');

/**
 * Writes rows and keeps the folder invariant: every path a row sits at has a
 * live folder row of its own, ancestors included.
 *
 * The drive lists a directory as `WHERE path = $2` and never invents folders, so
 * a file written under a path no folder row answers to is unreachable even
 * though its row is right there. Every writer that could do that — a nested
 * upload, a backup copy, a reindex — comes through here, so this is where the
 * invariant is kept instead of in each of them. It costs one lookup of the
 * batch's distinct parent paths when they all exist, which is the usual case.
 *
 * Folder ids no message and no sequence handed out (a hash synthesized for
 * display, or the 0 a failed send leaves behind) are never written as given:
 * the row is replaced by its path, and the path gets a sequence id below.
 */
async function insertItemRows(client: PoolClient, groupId: string, items: DiskIndexItem[]): Promise<void> {
  const rows: DiskIndexItem[] = [];
  const folders: DiskIndexFolderItem[] = [];
  const pathsToEnsure: string[] = [];
  for (const item of items) {
    pathsToEnsure.push(item.path);
    if (item.type === 'file') rows.push(item);
    else if (isWritableFolderId(item.id)) folders.push(item);
    else pathsToEnsure.push(getFolderFullPath(item));
  }

  if (folders.length > 0) rows.push(...await placeFolderRows(client, groupId, folders));
  await writeItemRows(client, groupId, rows);
  await ensureFolderRowsTx(client, groupId, pathsToEnsure);
}

/**
 * The plain upsert by id, one statement per SQL_PARAM_BATCH rows.
 *
 * Deduplicated by id first: one statement may not touch a row twice, and
 * Postgres answers a batch that tries with an error for the whole batch.
 */
async function writeItemRows(client: PoolClient, groupId: string, input: DiskIndexItem[]): Promise<void> {
  const items = [...new Map(input.map(item => [item.id, item])).values()];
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
}

export async function upsertItems(groupId: string, items: DiskIndexItem[]): Promise<void> {
  if (items.length === 0) return;
  await ensureDiskDb();
  await withTransaction(client => insertItemRows(client, groupId, items));
}

/**
 * Writes the finished file's row and drops its quota reservation together.
 *
 * These two have to be one transaction. Release first and lose the row, and the
 * bytes are never charged to anyone; write the row first and lose the release,
 * and they are charged twice — once as a stored file and once as an upload that
 * is still in flight, until the reservation's deadline passes hours later.
 */
export async function upsertItemsReleasingReservation(
  groupId: string,
  items: DiskIndexItem[],
  reservationId: string,
): Promise<void> {
  await ensureDiskDb();
  await withTransaction(async client => {
    if (items.length > 0) await insertItemRows(client, groupId, items);
    await client.query('DELETE FROM quota_reservations WHERE upload_id = $1', [reservationId]);
  });
}

/** Replaces a group's rows wholesale — what a full rebuild produces. */
export async function replaceGroupItems(groupId: string, items: DiskIndexItem[]): Promise<void> {
  await ensureDiskDb();
  await withTransaction(async client => {
    await client.query('DELETE FROM items WHERE group_id = $1', [groupId]);
    await insertItemRows(client, groupId, items);
  });
}

// ---------------------------------------------------------------------------
// Folder rows
//
// A folder is a row like any other, and the drive finds a directory's contents
// by `path` alone. So the rule everything below keeps is: one live folder row
// per place (parent path + name), and one for every path any live row sits at.
// Folders no Telegram message stands behind get their id from a sequence (see
// VIRTUAL_FOLDER_ID_SEQUENCE in pgSchema.ts), never from a hash of the path.
// ---------------------------------------------------------------------------

/** 'FOLD' — the advisory lock class this module uses, next to the group's hash. */
const FOLDER_LOCK_CLASS = 0x464f4c44;

/**
 * Serialises everything that writes folder rows in one group, until the end of
 * the transaction.
 *
 * Looking for a folder and then inserting it is a race — two uploads into the
 * same new folder each find it missing — and the unique index that would settle
 * the race may be absent (see ensureFolderUniqueIndex). The lock settles it
 * either way, and COMMIT or ROLLBACK releases it, so there is nothing to forget.
 * Taking it a second time in the same transaction returns at once.
 */
async function lockGroupFolders(client: PoolClient, groupId: string): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [FOLDER_LOCK_CLASS, groupId]);
}

/** A real message id, or one the sequence handed out. Anything else is never written. */
function isWritableFolderId(id: number): boolean {
  return id > 0 || id <= VIRTUAL_FOLDER_ID_START;
}

/** Real folders over virtual ones, then the lower id — the migration's choice too. */
function prefersFolder(candidate: number, held: number): boolean {
  if ((candidate > 0) !== (held > 0)) return candidate > 0;
  return candidate < held;
}

async function rowsOf<T extends QueryResultRow>(client: PoolClient, text: string, params: unknown[]): Promise<T[]> {
  return (await client.query<T>(text, params)).rows;
}

function placeKey(parentPath: string, name: string): string {
  return `${parentPath}\u0000${name}`;
}

function joinFolderPath(parentPath: string, name: string): string {
  const parent = normalizeFolderPath(parentPath);
  return parent === '/' ? `/${name}` : `${parent}/${name}`;
}

/** `/a/b` as its parent `/a` and name `b`; null for the root. */
export function splitFolderPath(fullPath: string): { parent: string; name: string } | null {
  const parts = normalizeFolderPath(fullPath).split('/').filter(Boolean);
  const name = parts[parts.length - 1];
  if (name === undefined) return null;
  return { parent: parts.length === 1 ? '/' : `/${parts.slice(0, -1).join('/')}`, name };
}

/**
 * Every folder the given paths need — each of them and all of its ancestors,
 * never the root — shallowest first, without repeats.
 */
export function folderPathsWithAncestors(paths: Iterable<string>): string[] {
  const wanted = new Set<string>();
  for (const raw of paths) {
    const parts = normalizeFolderPath(raw).split('/').filter(Boolean);
    for (let depth = 1; depth <= parts.length; depth++) wanted.add(`/${parts.slice(0, depth).join('/')}`);
  }
  const depthOf = (fullPath: string) => fullPath.split('/').length;
  return [...wanted].sort((a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : a > b ? 1 : 0));
}

function splitAll(fullPaths: string[]): { fullPaths: string[]; parents: string[]; names: string[] } {
  const result = { fullPaths: [] as string[], parents: [] as string[], names: [] as string[] };
  for (const fullPath of fullPaths) {
    const split = splitFolderPath(fullPath);
    if (split === null) continue;
    result.fullPaths.push(fullPath);
    result.parents.push(split.parent);
    result.names.push(split.name);
  }
  return result;
}

/** Which of these full paths have a live folder row. */
async function findLiveFolderPaths(client: PoolClient, groupId: string, fullPaths: string[]): Promise<Set<string>> {
  const { parents, names } = splitAll(fullPaths);
  if (names.length === 0) return new Set();
  const rows = await rowsOf<{ path: string; name: string }>(client, `
    SELECT DISTINCT f.path, f.name
    FROM items f
    JOIN unnest($2::text[], $3::text[]) AS wanted(path, name)
      ON f.path = wanted.path AND f.name = wanted.name
    WHERE f.group_id = $1 AND f.type = 'folder' AND f.deleted_at IS NULL
  `, [groupId, parents, names]);
  return new Set(rows.map(row => joinFolderPath(row.path, row.name)));
}

/**
 * Brings a trashed folder back where live content needs one, instead of adding
 * a second row next to it.
 *
 * Without this, a folder that was trashed while something under it stayed (or
 * came back) live was "created" on every run and stayed invisible: the upsert
 * that was meant to recreate it landed on the trashed row by id and never
 * touched `deleted_at`. Where several trashed rows share the place, a real
 * folder message wins over a placeholder, then the most recently deleted.
 */
async function reviveFolderRows(client: PoolClient, groupId: string, fullPaths: string[]): Promise<Set<string>> {
  const { parents, names } = splitAll(fullPaths);
  if (names.length === 0) return new Set();
  const rows = await rowsOf<{ path: string; name: string }>(client, `
    UPDATE items i SET deleted_at = NULL
    FROM (
      SELECT DISTINCT ON (f.path, f.name) f.id
      FROM items f
      JOIN unnest($2::text[], $3::text[]) AS wanted(path, name)
        ON f.path = wanted.path AND f.name = wanted.name
      WHERE f.group_id = $1 AND f.type = 'folder' AND f.deleted_at IS NOT NULL
      ORDER BY f.path, f.name, (f.id > 0) DESC, f.deleted_at DESC, f.id ASC
    ) pick
    WHERE i.group_id = $1 AND i.id = pick.id
    RETURNING i.path, i.name
  `, [groupId, parents, names]);
  return new Set(rows.map(row => joinFolderPath(row.path, row.name)));
}

/**
 * Inserts placeholder folders with ids from the sequence. `ON CONFLICT DO
 * NOTHING` names no target on purpose: it then covers the folder uniqueness
 * index when it exists and does not fail when it does not, and it can never
 * turn into an update of somebody else's row — which is how the hash-id upsert
 * renamed folders it collided with.
 *
 * A folder under `/home/<user>` belongs to that user, exactly as one created
 * from their personal drive would; left without an owner it would sit in the
 * shared space, visible to everyone and charged to nobody.
 */
async function insertVirtualFolderRows(client: PoolClient, groupId: string, fullPaths: string[]): Promise<Set<string>> {
  const { fullPaths: kept, parents, names } = splitAll(fullPaths);
  if (names.length === 0) return new Set();
  const owners = kept.map(fullPath => ownerFromPath(fullPath));
  const rows = await rowsOf<{ path: string; name: string }>(client, `
    INSERT INTO items (id, group_id, type, name, path, date, is_chunked, is_broken, owner_username)
    SELECT nextval('${VIRTUAL_FOLDER_ID_SEQUENCE}'), $1::text, 'folder', wanted.name, wanted.path, $4::bigint, 0, 0, wanted.owner
    FROM unnest($2::text[], $3::text[], $5::text[]) AS wanted(path, name, owner)
    WHERE NOT EXISTS (
      SELECT 1 FROM items f
      WHERE f.group_id = $1 AND f.type = 'folder' AND f.deleted_at IS NULL
        AND f.path = wanted.path AND f.name = wanted.name
    )
    ON CONFLICT DO NOTHING
    RETURNING path, name
  `, [groupId, parents, names, Math.floor(Date.now() / 1000), owners]);
  return new Set(rows.map(row => joinFolderPath(row.path, row.name)));
}

/**
 * Gives every folder `paths` need a live row, inside the caller's transaction.
 *
 * When they all exist this is one query and takes no lock — the case every
 * upload into an existing folder hits. Otherwise, under the group's folder lock:
 * revive trashed rows where they exist, insert the rest with sequence ids.
 */
async function ensureFolderRowsTx(
  client: PoolClient,
  groupId: string,
  paths: Iterable<string>,
): Promise<{ created: number; revived: number }> {
  const wanted = folderPathsWithAncestors(paths);
  if (wanted.length === 0) return { created: 0, revived: 0 };

  const present = await findLiveFolderPaths(client, groupId, wanted);
  let missing = wanted.filter(fullPath => !present.has(fullPath));
  if (missing.length === 0) return { created: 0, revived: 0 };

  await lockGroupFolders(client, groupId);
  // Asked again under the lock: whoever held it may have just made some of them.
  const madeMeanwhile = await findLiveFolderPaths(client, groupId, missing);
  missing = missing.filter(fullPath => !madeMeanwhile.has(fullPath));
  if (missing.length === 0) return { created: 0, revived: 0 };

  const revived = await reviveFolderRows(client, groupId, missing);
  missing = missing.filter(fullPath => !revived.has(fullPath));

  let created = 0;
  for (let attempt = 0; attempt < 2 && missing.length > 0; attempt++) {
    // A path still missing after an insert lost to the primary key: the
    // sequence is behind ids restored from elsewhere. Move it past them, once.
    if (attempt > 0) await client.query(SYNC_VIRTUAL_FOLDER_SEQUENCE_SQL);
    const inserted = await insertVirtualFolderRows(client, groupId, missing);
    created += inserted.size;
    missing = missing.filter(fullPath => !inserted.has(fullPath));
    if (missing.length === 0) break;
    const appeared = await findLiveFolderPaths(client, groupId, missing);
    missing = missing.filter(fullPath => !appeared.has(fullPath));
  }
  if (missing.length > 0) {
    // Not thrown: the rows that needed these folders are already written in
    // this transaction, and losing them — an upload whose bytes are in Telegram
    // — is worse than a folder the next write or backup pass will create.
    logger.warn('Folder rows could not be created', { groupId, missing: missing.slice(0, 20) });
  }
  return { created, revived: revived.size };
}

/**
 * Decides which incoming folder rows may be written, against the batch itself
 * and against the live folders already in their places.
 *
 * A real folder message takes over from a placeholder (the placeholder is
 * deleted — nothing stands behind it); otherwise whoever holds a place keeps it
 * and the incoming row is dropped. That is what a rebuild needs when a group
 * holds the same folder message twice, and what an upsert of a folder that
 * already exists needs, without either one failing on the unique index.
 */
async function placeFolderRows(
  client: PoolClient,
  groupId: string,
  folders: DiskIndexFolderItem[],
): Promise<DiskIndexFolderItem[]> {
  await lockGroupFolders(client, groupId);

  const byPlace = new Map<string, DiskIndexFolderItem>();
  for (const folder of folders) {
    const key = placeKey(folder.path, folder.name);
    const held = byPlace.get(key);
    if (held === undefined || prefersFolder(folder.id, held.id)) byPlace.set(key, folder);
  }
  const candidates = [...byPlace.values()];

  const occupants = await rowsOf<{ id: number; path: string; name: string }>(client, `
    SELECT f.id, f.path, f.name
    FROM items f
    JOIN unnest($2::text[], $3::text[]) AS wanted(path, name)
      ON f.path = wanted.path AND f.name = wanted.name
    WHERE f.group_id = $1 AND f.type = 'folder' AND f.deleted_at IS NULL
  `, [groupId, candidates.map(folder => folder.path), candidates.map(folder => folder.name)]);
  const occupantsByPlace = new Map<string, number[]>();
  for (const row of occupants) {
    const key = placeKey(row.path, row.name);
    occupantsByPlace.set(key, [...(occupantsByPlace.get(key) ?? []), Number(row.id)]);
  }

  const placed: DiskIndexFolderItem[] = [];
  const displaced: number[] = [];
  for (const folder of candidates) {
    const others = (occupantsByPlace.get(placeKey(folder.path, folder.name)) ?? []).filter(id => id !== folder.id);
    if (others.length === 0) {
      placed.push(folder);
    } else if (folder.id > 0 && others.every(id => id <= 0)) {
      displaced.push(...others);
      placed.push(folder);
    }
  }

  if (displaced.length > 0) {
    await client.query(`DELETE FROM items WHERE group_id = $1 AND type = 'folder' AND id = ANY($2::bigint[])`, [groupId, displaced]);
  }
  const dropped = folders.length - placed.length;
  if (dropped > 0) {
    logger.info('Folder rows not written: their place is already taken', { groupId, dropped });
  }
  return placed;
}

/**
 * Clears the place a folder row is about to move to, and says whether the row
 * still has a place to go.
 *
 * Contents follow paths, not folder ids, so moving a folder onto one that is
 * already there is a merge: both folders' contents end up under one path. Of
 * the two rows a real folder message beats a placeholder, and the one already
 * there beats the arrival. The loser is deleted; if it is the arriving row and
 * a real message, that message stays in the group with a caption naming the
 * place, which a rebuild reads as the duplicate it is (see placeFolderRows).
 * Two live rows in one place is what the unique index refuses, and the refusal
 * would come after the captions already say the move happened.
 */
async function makeRoomForFolder(
  client: PoolClient,
  groupId: string,
  folderId: number,
  parentPath: string,
  name: string,
): Promise<boolean> {
  const occupants = (await rowsOf<{ id: number }>(client, `
    SELECT id FROM items
    WHERE group_id = $1 AND type = 'folder' AND deleted_at IS NULL AND path = $2 AND name = $3 AND id <> $4
  `, [groupId, parentPath, name, folderId])).map(row => Number(row.id));
  if (occupants.length === 0) return true;

  if (folderId > 0 && occupants.every(id => id <= 0)) {
    await client.query(`DELETE FROM items WHERE group_id = $1 AND type = 'folder' AND id = ANY($2::bigint[])`, [groupId, occupants]);
    return true;
  }
  await client.query(`DELETE FROM items WHERE group_id = $1 AND type = 'folder' AND id = $2`, [groupId, folderId]);
  return false;
}

/**
 * makeRoomForFolder for every folder inside a subtree about to be re-pathed
 * from `oldFullPath` to `newFullPath`: moving `/a/x` onto an existing `/b/x`
 * meets `/b/x/sub` with `/a/x/sub` as well.
 */
async function mergeSubtreeFolders(
  client: PoolClient,
  groupId: string,
  oldFullPath: string,
  newFullPath: string,
  owner: string | undefined,
): Promise<void> {
  const params: unknown[] = [groupId, oldFullPath, newFullPath];
  let ownerSql = '';
  if (owner !== undefined) {
    params.push(owner);
    ownerSql = `AND m.owner_username = $${params.length}`;
  }
  const movingFolder = `
    m.group_id = $1 AND m.type = 'folder' AND m.deleted_at IS NULL ${ownerSql}
    AND (m.path = $2 OR starts_with(m.path, $2 || '/'))`;
  const occupantOfDestination = `
    d.group_id = $1 AND d.type = 'folder' AND d.deleted_at IS NULL
    AND d.path = $3 || substring(m.path from length($2) + 1) AND d.name = m.name
    AND NOT (d.path = $2 OR starts_with(d.path, $2 || '/'))`;

  // Placeholders a real arriving folder takes over from.
  await client.query(`
    DELETE FROM items d
    WHERE d.group_id = $1 AND d.type = 'folder' AND d.deleted_at IS NULL AND d.id <= 0
      AND EXISTS (SELECT 1 FROM items m WHERE ${movingFolder} AND m.id > 0 AND ${occupantOfDestination})
  `, params);
  // Whatever still occupies a destination now beats the arrival.
  await client.query(`
    DELETE FROM items m
    WHERE ${movingFolder}
      AND EXISTS (SELECT 1 FROM items d WHERE ${occupantOfDestination})
  `, params);
}

/**
 * Gives every ancestor of `paths` a live folder row of its own, and reports how
 * many had to be created and how many were brought back from the trash.
 *
 * A file's `path` column is a string, not a link: writing a row at
 * `/Учебники/Химия` does not bring `/Учебники/Химия` into being, and a folder
 * nobody wrote a row for is a folder nobody can open. A backup produced exactly
 * that — 1416 copies landed in twenty folders, two folder rows existed, and
 * eighteen folders' worth of files were invisible in the target. The write
 * layer now keeps this on its own (insertItemRows); this is for whole-group
 * passes such as the backup's mirror of the source's folders.
 */
export async function ensureFolderRowsForPaths(
  groupId: string,
  paths: string[],
): Promise<{ created: number; revived: number }> {
  await ensureDiskDb();
  return withTransaction(client => ensureFolderRowsTx(client, groupId, paths));
}

/** ensureFolderRowsForPaths for every path the group's own live rows imply. */
export async function ensureGroupFolderRows(groupId: string): Promise<{ created: number; revived: number }> {
  return ensureFolderRowsForPaths(groupId, await listRequiredFolderPaths(groupId));
}

/**
 * Removes rows outright, together with any chunked file that owned one of the
 * removed ids as a part — a file missing a chunk is not a file.
 */
export async function deleteItems(groupId: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  // One transaction: a failure between the two used to leave the rows gone and
  // their parent file still listed with a chunk missing.
  await withTransaction(async client => {
    await client.query('DELETE FROM items WHERE group_id = $1 AND id = ANY($2::bigint[])', [groupId, ids]);
    await client.query(
      `
        DELETE FROM items
        WHERE group_id = $1
          AND is_chunked = 1
          AND deleted_at IS NULL
          AND ${chunkIdsContainAny('$2')}
      `,
      [groupId, ids],
    );
  });
}

export async function softDeleteItems(groupId: string, ids: number[], deletedAt: number): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await query('UPDATE items SET deleted_at = $3 WHERE group_id = $1 AND id = ANY($2::bigint[])', [groupId, ids, deletedAt]);
}

export async function restoreItemsDb(groupId: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await withTransaction(client => restoreRows(client, groupId, ids, undefined));
}

/**
 * Takes rows out of the trash, keeping both folder rules. Returns the ids
 * restored.
 *
 * A trashed folder whose place has since been taken (the backup or an upload
 * recreated it, or the same name was made again) cannot simply come back — that
 * would be two live folders in one place. A real folder message takes over from
 * a placeholder; otherwise the folder row stays in the trash and its contents
 * come back into the folder already there, which is what they are filed under
 * anyway. And a file restored into a folder that is still in the trash brings
 * that folder back with it: before, the file returned to a path nothing listed.
 */
async function restoreRows(
  client: PoolClient,
  groupId: string,
  ids: number[],
  owner: string | undefined,
): Promise<number[]> {
  await lockGroupFolders(client, groupId);
  const params: unknown[] = [groupId, ids];
  let ownerSql = '';
  let pickOwnerSql = '';
  if (owner !== undefined) {
    params.push(owner);
    ownerSql = `AND r.owner_username = $${params.length}`;
    pickOwnerSql = `AND c.owner_username = $${params.length}`;
  }

  await client.query(`
    DELETE FROM items l
    WHERE l.group_id = $1 AND l.type = 'folder' AND l.deleted_at IS NULL AND l.id <= 0
      AND EXISTS (
        SELECT 1 FROM items r
        WHERE r.group_id = $1 AND r.id = ANY($2::bigint[]) AND r.type = 'folder'
          AND r.deleted_at IS NOT NULL AND r.id > 0 ${ownerSql}
          AND r.path = l.path AND r.name = l.name
      )
  `, params);

  const restored = await rowsOf<{ id: number; path: string }>(client, `
    UPDATE items r SET deleted_at = NULL
    WHERE r.group_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NOT NULL ${ownerSql}
      AND (
        r.type <> 'folder'
        OR (
          r.id IN (
            SELECT DISTINCT ON (c.path, c.name) c.id
            FROM items c
            WHERE c.group_id = $1 AND c.id = ANY($2::bigint[]) AND c.type = 'folder'
              AND c.deleted_at IS NOT NULL ${pickOwnerSql}
            ORDER BY c.path, c.name, (c.id > 0) DESC, c.id ASC
          )
          AND NOT EXISTS (
            SELECT 1 FROM items l
            WHERE l.group_id = $1 AND l.type = 'folder' AND l.deleted_at IS NULL
              AND l.path = r.path AND l.name = r.name
          )
        )
      )
    RETURNING r.id, r.path
  `, params);

  await ensureFolderRowsTx(client, groupId, restored.map(row => row.path));
  return restored.map(row => Number(row.id));
}

export async function getTrashedItems(groupId: string): Promise<any[]> {
  await ensureDiskDb();
  return query<any>('SELECT * FROM items WHERE group_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', [groupId]);
}

/** One folder row by its parent path and name, or null. */
export async function findFolderRow(
  groupId: string,
  parentPath: string,
  name: string,
): Promise<DiskIndexItem | null> {
  await ensureDiskDb();
  const rows = await query<any>(
    `SELECT * FROM items
     WHERE group_id = $1 AND type = 'folder' AND deleted_at IS NULL AND path = $2 AND name = $3
     LIMIT 1`,
    [groupId, parentPath, name]);
  return rows[0] ? deserializeRow(rows[0]) : null;
}

/**
 * One user's trash, and nobody else's.
 *
 * `deletedAt` is carried alongside the item rather than inside it: the item
 * shape describes a live file and has no field for it, but the trash view needs
 * it to say how long is left. Reading it off `deserializeRow` alone gave every
 * entry a deletion time of zero, and so a countdown that always said today.
 */
export async function getOwnedTrashedItems(
  groupId: string,
  owner: string,
): Promise<Array<DiskIndexItem & { deletedAt: number }>> {
  await ensureDiskDb();
  const rows = await query<any>(
    `SELECT * FROM items
     WHERE group_id = $1 AND owner_username = $2 AND deleted_at IS NOT NULL
     ORDER BY deleted_at DESC`,
    [groupId, owner]);
  return rows.map(row => ({ ...deserializeRow(row), deletedAt: Number(row.deleted_at) }));
}

/**
 * Every Telegram message id standing behind these rows.
 *
 * A chunked file is one row and many messages: the row's id is its *first*
 * chunk, and the rest live in `chunk_ids`. Deleting by row id therefore removes
 * one message and abandons the others in the group, where nothing accounts for
 * them any more — the file is gone from the index while its bytes still count
 * against the group's capacity. Anything that deletes for good has to expand the
 * ids through here first.
 */
export async function collectMessageIdsForItems(groupId: string, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  await ensureDiskDb();
  const rows = await query<{ id: number; chunk_ids: string | null }>(
    'SELECT id, chunk_ids FROM items WHERE group_id = $1 AND id = ANY($2::bigint[])',
    [groupId, ids]);

  const messageIds = new Set<number>();
  for (const row of rows) {
    messageIds.add(Number(row.id));
    if (!row.chunk_ids) continue;
    try {
      const parsed: unknown = JSON.parse(row.chunk_ids);
      if (Array.isArray(parsed)) {
        for (const chunkId of parsed) {
          const numeric = Number(chunkId);
          if (Number.isInteger(numeric)) messageIds.add(numeric);
        }
      }
    } catch {
      // A row whose chunk list cannot be read still gets its own id deleted;
      // losing the parts is better than losing the whole delete.
    }
  }
  // Only real message ids. A folder synthesised by the index has no message
  // behind it and carries a non-positive id; handed to deleteMessages, it can
  // fail the whole batch, and with it every purge of that disk.
  return [...messageIds].filter(id => id > 0);
}

/**
 * Restores rows belonging to this owner. Returns the ids it actually restored.
 *
 * No quota check is needed, and that is a property of charging the trash: the
 * bytes were never given back, so coming out of the trash costs nothing new.
 */
export async function restoreOwnedItems(groupId: string, ids: number[], owner: string): Promise<number[]> {
  if (ids.length === 0) return [];
  await ensureDiskDb();
  return withTransaction(client => restoreRows(client, groupId, ids, owner));
}

/**
 * Deletes rows for good, but only this owner's, and only from the trash.
 *
 * `deleted_at IS NOT NULL` is part of the condition rather than a separate
 * check: without it this would be a hard delete that skips the trash entirely,
 * reachable by passing a live id to a purge endpoint.
 */
export async function purgeOwnedItemsByIds(groupId: string, ids: number[], owner: string): Promise<number[]> {
  if (ids.length === 0) return [];
  await ensureDiskDb();
  const rows = await query<{ id: number }>(
    `DELETE FROM items
     WHERE group_id = $1 AND id = ANY($2::bigint[]) AND owner_username = $3 AND deleted_at IS NOT NULL
     RETURNING id`,
    [groupId, ids, owner]);
  return rows.map(row => Number(row.id));
}

/**
 * Ids of trash past its thirty days, without deleting anything.
 *
 * Separate from the delete because the messages behind a row can only be found
 * while the row is still there: a chunked file keeps its part ids in
 * `chunk_ids`, so collecting them has to happen before the purge, not after.
 */
export async function listExpiredTrashIds(groupId: string): Promise<number[]> {
  await ensureDiskDb();
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const rows = await query<{ id: number }>(
    'SELECT id FROM items WHERE group_id = $1 AND deleted_at IS NOT NULL AND deleted_at < $2',
    [groupId, cutoff]);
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

/** Whether any row on any disk, live or in the trash, still names this owner. */
export async function hasItemsOwnedBy(owner: string): Promise<boolean> {
  await ensureDiskDb();
  const rows = await query<{ one: number }>(
    'SELECT 1 AS one FROM items WHERE owner_username = $1 LIMIT 1',
    [owner]);
  return rows.length > 0;
}

/**
 * Everything inside a folder, the folder itself included, owned by this user.
 *
 * Descendants are matched with `starts_with`, which compares bytes. The obvious
 * alternatives are both wrong here: a `LIKE prefix || '/%'` would have to escape
 * `_` and `%`, so a folder named `a_b` would swallow `axb`; and the range
 * `[prefix || '/', prefix || '0')` — which reads as sound, since '/' is 0x2F and
 * '0' is 0x30 — only holds under the C collation. This database is en_US.UTF-8,
 * where punctuation carries a different weight and `/x/src0` sorts *before*
 * `/x/src/inner`, so the upper bound cuts the subtree off after its first level.
 */
export async function listOwnedSubtree(
  groupId: string,
  owner: string,
  folderFullPath: string,
): Promise<DiskIndexItem[]> {
  await ensureDiskDb();
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 AND owner_username = $2 AND deleted_at IS NULL
        AND (
          (path = $3 AND type = 'folder' AND name = $4)
          OR path = $3 || '/' || $4
          OR starts_with(path, $3 || '/' || $4 || '/')
        )
      ORDER BY path, id
    `,
    [groupId, owner, parentOf(folderFullPath), nameOf(folderFullPath)]);
  return rows.map(deserializeRow);
}

function parentOf(fullPath: string): string {
  const cut = fullPath.lastIndexOf('/');
  return cut <= 0 ? '/' : fullPath.slice(0, cut);
}

function nameOf(fullPath: string): string {
  return fullPath.slice(fullPath.lastIndexOf('/') + 1);
}

/**
 * Moves a folder and everything under it, re-pathing the subtree in one go.
 *
 * `moveItemsToPath` cannot do this: it sets one path on the rows it is given,
 * which for a folder would move the folder and leave its contents pointing at a
 * path that no longer exists — a folder that looks empty next to files with no
 * folder. The descendants' paths are rewritten by prefix instead, inside one
 * transaction so the tree is never half moved.
 */
export async function moveOwnedSubtree(
  groupId: string,
  owner: string,
  folderFullPath: string,
  newParentPath: string,
): Promise<number> {
  await ensureDiskDb();
  const folderName = nameOf(folderFullPath);
  const oldParent = parentOf(folderFullPath);
  const newFullPath = newParentPath === '/' ? `/${folderName}` : `${newParentPath}/${folderName}`;

  return withTransaction(async client => {
    await lockGroupFolders(client, groupId);
    const folders = await rowsOf<{ id: number }>(client,
      `SELECT id FROM items
       WHERE group_id = $1 AND owner_username = $2 AND deleted_at IS NULL
         AND type = 'folder' AND path = $3 AND name = $4
       ORDER BY id`,
      [groupId, owner, oldParent, folderName]);

    // One at a time: a second row in the same place (possible while the unique
    // index is missing) has to find the first already moved and merge into it.
    for (const folder of folders) {
      if (await makeRoomForFolder(client, groupId, Number(folder.id), newParentPath, folderName)) {
        await client.query(`UPDATE items SET path = $3 WHERE group_id = $1 AND id = $2`, [groupId, folder.id, newParentPath]);
      }
    }
    await mergeSubtreeFolders(client, groupId, folderFullPath, newFullPath, owner);

    const descendants = await client.query(
      `UPDATE items SET path = $4 || substring(path from length($3) + 1)
       WHERE group_id = $1 AND owner_username = $2 AND deleted_at IS NULL
         AND (path = $3 OR starts_with(path, $3 || '/'))
       RETURNING id`,
      [groupId, owner, folderFullPath, newFullPath]);

    await ensureFolderRowsTx(client, groupId, [newParentPath]);
    return folders.length > 0 ? descendants.rows.length + 1 : 0;
  });
}

/**
 * Everything in a folder's subtree, the folder row included, live and trashed.
 *
 * Trashed rows are part of it on purpose: a file deleted from a folder that is
 * then moved has to be restored into the folder's new place, not its old one.
 * `owner` narrows it to one account's rows; without it every row counts, which
 * is what the shared drive wants.
 */
export async function listSubtree(
  groupId: string,
  folderId: number,
  folderFullPath: string,
  options: { owner?: string } = {},
): Promise<DiskIndexItem[]> {
  await ensureDiskDb();
  const params: unknown[] = [groupId, folderId, folderFullPath];
  let ownerSql = '';
  if (options.owner !== undefined) {
    params.push(options.owner);
    ownerSql = `AND owner_username = $${params.length}`;
  }
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 ${ownerSql}
        AND (id = $2 OR path = $3 OR starts_with(path, $3 || '/'))
      ORDER BY path, id
    `,
    params);
  return rows.map(deserializeRow);
}

/**
 * Gives a folder a new place or name and carries its subtree along.
 *
 * The folder row gets `newParentPath` and `newName`; every descendant has the
 * old full path swapped for the new one at the front of its own path. One
 * transaction, so the tree is never half moved. Moving or renaming only the
 * folder row — what /api/move, the personal rename and WebDAV MOVE all did —
 * left its contents under a path no folder answers to: an empty folder in one
 * place, files nobody can reach in the other.
 */
export async function reRootFolder(
  groupId: string,
  folderId: number,
  oldFullPath: string,
  newParentPath: string,
  newName: string,
  options: { owner?: string } = {},
): Promise<number> {
  await ensureDiskDb();
  const newFullPath = newParentPath === '/' ? `/${newName}` : `${newParentPath}/${newName}`;
  const params: unknown[] = [groupId, oldFullPath, newFullPath];
  let ownerSql = '';
  if (options.owner !== undefined) {
    params.push(options.owner);
    ownerSql = `AND owner_username = $${params.length}`;
  }

  return withTransaction(async client => {
    await lockGroupFolders(client, groupId);
    if (await makeRoomForFolder(client, groupId, folderId, newParentPath, newName)) {
      await client.query(
        `UPDATE items SET path = $3, name = $4 WHERE group_id = $1 AND id = $2 AND type = 'folder'`,
        [groupId, folderId, newParentPath, newName]);
    }
    await mergeSubtreeFolders(client, groupId, oldFullPath, newFullPath, options.owner);
    const descendants = await client.query(
      `UPDATE items SET path = $3 || substring(path from length($2) + 1)
       WHERE group_id = $1 ${ownerSql}
         AND (path = $2 OR starts_with(path, $2 || '/'))
       RETURNING id`,
      params);
    // The destination itself may never have had a row: /api/move accepts any
    // path, and a folder moved under one nobody created was unreachable.
    await ensureFolderRowsTx(client, groupId, [newParentPath]);
    return descendants.rows.length + 1;
  });
}

/**
 * Moves items to a folder, each keeping its own name.
 *
 * `moveItems` below takes a single filename and writes it to every id, which is
 * right for the one-item case it was written for and wrong for a selection: the
 * items all end up named after whichever one the client happened to send.
 */
export async function moveItemsToPath(groupId: string, ids: number[], newPath: string): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await withTransaction(client => moveRows(client, groupId, ids, newPath, null));
}

export async function moveItems(groupId: string, ids: number[], newPath: string, newFilename: string): Promise<void> {
  if (ids.length === 0) return;
  await ensureDiskDb();
  await withTransaction(client => moveRows(client, groupId, ids, newPath, newFilename));
}

/**
 * Re-paths rows (and renames them, when `newName` is given), then makes sure
 * the destination exists as a folder.
 *
 * The destination comes straight from the request — /api/move takes any valid
 * path — and a file moved under a path no folder row answers to vanished from
 * the drive. Folder rows among the ids move one at a time through
 * makeRoomForFolder, so two of them cannot land in one place.
 */
async function moveRows(
  client: PoolClient,
  groupId: string,
  ids: number[],
  newPath: string,
  newName: string | null,
): Promise<void> {
  const folders = await rowsOf<{ id: number; name: string }>(client,
    `SELECT id, name FROM items
     WHERE group_id = $1 AND id = ANY($2::bigint[]) AND type = 'folder' AND deleted_at IS NULL
     ORDER BY id`,
    [groupId, ids]);
  if (folders.length > 0) await lockGroupFolders(client, groupId);
  for (const folder of folders) {
    const name = newName ?? folder.name;
    if (await makeRoomForFolder(client, groupId, Number(folder.id), newPath, name)) {
      await client.query('UPDATE items SET path = $3, name = $4 WHERE group_id = $1 AND id = $2',
        [groupId, folder.id, newPath, name]);
    }
  }

  const folderIds = new Set(folders.map(folder => Number(folder.id)));
  const rest = ids.filter(id => !folderIds.has(id));
  if (rest.length > 0) {
    if (newName === null) {
      await client.query('UPDATE items SET path = $3 WHERE group_id = $1 AND id = ANY($2::bigint[])',
        [groupId, rest, newPath]);
    } else {
      await client.query('UPDATE items SET path = $3, name = $4 WHERE group_id = $1 AND id = ANY($2::bigint[])',
        [groupId, rest, newPath, newName]);
    }
  }
  await ensureFolderRowsTx(client, groupId, [newPath]);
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

/**
 * Rows whose `chunk_ids` holds the message id in the bigint parameter
 * `idParam`.
 *
 * Written as containment so idx_items_chunk_ids can answer it; unpacking the
 * array with `jsonb_array_elements_text` instead meant parsing `chunk_ids` of
 * every row in the group on every call. `chunk_ids IS NOT NULL` adds nothing to
 * the result — the expression is NULL then anyway — but it is the index's
 * predicate, and the planner only uses a partial index for a query that
 * visibly stays inside it.
 *
 * The same rows as before for every value a writer produces: `@>` compares the
 * ids as JSON numbers and the old form compared them as bigints, and only
 * integer arrays get past CHUNK_IDS_JSONB_SQL. A value outside that shape
 * matches nothing here, where the old form raised an error for the whole query.
 */
function chunkIdsContain(idParam: string): string {
  return `(chunk_ids IS NOT NULL AND ${CHUNK_IDS_JSONB_SQL} @> jsonb_build_array(${idParam}::bigint))`;
}

/**
 * chunkIdsContain for any of the ids in the bigint[] parameter `idsParam`.
 *
 * `@> ANY(array of one-element arrays)` rather than a single `@>`: containment
 * of `[a, b]` means both, and this has to mean either. GIN cannot take an array
 * of keys in one plain index scan, but a bitmap scan can, and the array comes
 * from an uncorrelated sub-select that is computed once before the scan.
 */
function chunkIdsContainAny(idsParam: string): string {
  return `(chunk_ids IS NOT NULL AND ${CHUNK_IDS_JSONB_SQL} @> ANY(ARRAY(
    SELECT jsonb_build_array(chunk_id) FROM unnest(${idsParam}::bigint[]) AS chunk_id
  )))`;
}

/** Matches the given ids, and any chunked file that owns one of them. */
function idOrChunkMatch(idsParam: string): string {
  return `(
    id = ANY(${idsParam}::bigint[])
    OR ${chunkIdsContainAny(idsParam)}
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
  await withTransaction(async client => {
    await client.query(
      `UPDATE items SET ${assignments.join(', ')}
       WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND ${idOrChunkMatch('$2')}`,
      values,
    );
    // `path` is one of the fields this accepts, and a file given a path no
    // folder answers to is as lost as one moved there.
    if (typeof fields['path'] === 'string') await ensureFolderRowsTx(client, groupId, [fields['path']]);
  });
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

/**
 * Which disks a query covers.
 *
 * One disk, or several: a reader may be granted more than one, and the library
 * and the favourites list them together rather than making them pick. Every row
 * already carries its `group_id`, so this is a widened predicate and not a
 * second query per disk. An empty list matches nothing, which is the right
 * answer for an account that was granted no disk at all.
 */
export type DiskScope = string | readonly string[];

function diskScopeIds(scope: DiskScope): string[] {
  return typeof scope === 'string' ? [scope] : [...scope];
}

/**
 * Favourite ids grouped by the disk they are on.
 *
 * A flat list of ids cannot describe favourites across disks: ids are message
 * ids, unique per disk and not globally, so the same number names a different
 * file on each. Grouping is what lets a caller draw a filled star against the
 * right one.
 */
export async function getFavoriteIdsByDisk(
  scope: DiskScope,
  username = 'admin',
): Promise<Record<string, number[]>> {
  await ensureDiskDb();
  const rows = await query<{ group_id: string; item_id: number }>(
    `SELECT group_id, item_id FROM favorites
     WHERE group_id = ANY($1::text[]) AND username = $2 ORDER BY added_at DESC`,
    [diskScopeIds(scope), username]);
  const byDisk: Record<string, number[]> = {};
  for (const row of rows) {
    const key = String(row.group_id);
    (byDisk[key] ??= []).push(Number(row.item_id));
  }
  return byDisk;
}

export async function getFavoriteItems(
  disks: DiskScope,
  username = 'admin',
  scope: DriveScope = {},
): Promise<any[]> {
  await ensureDiskDb();
  const params: unknown[] = [diskScopeIds(disks), username];
  // The owner rule only, not the whole drive rule: a user's own personal file is
  // a legitimate favourite and lives under the reserved prefix by design.
  const visibility = ownerVisibilitySql(scope.viewerUsername, params, 'i');
  return query<any>(
    `
      SELECT i.* FROM items i
      INNER JOIN favorites f ON f.group_id = i.group_id AND f.item_id = i.id
      WHERE i.group_id = ANY($1::text[]) AND i.deleted_at IS NULL AND f.username = $2${visibility}
      ORDER BY f.added_at DESC
    `,
    params,
  );
}

// ---------------------------------------------------------------------------
// Browsing
//
// The drive and the library used to be served by building a group's entire
// index in memory on every request. These queries answer with the one page
// actually on screen, whatever the group's size.
// ---------------------------------------------------------------------------

/**
 * Restricts a drive listing to what one caller is allowed to see.
 *
 * An omitted viewer means no restriction whatsoever: the admin drive, the backup
 * runner, the rebuild — callers that must see a whole group. The WebDAV bridge
 * is deliberately among them: it authenticates with a shared secret as a local
 * admin-only process, so it reads what the admin reads. Should it ever grow
 * per-user credentials, it has to start passing a viewer.
 *
 * Anything serving a plain user has to pass their username, or personal files
 * appear in the shared drive.
 *
 * Two conditions, deliberately overlapping. The prefix test is the actual gate:
 * the shared drive stops at the reserved personal root, and a user reaches their
 * own files through their personal section instead. The owner test is there so
 * that a personal row which somehow ends up outside that prefix — moved by an
 * admin, restored from an old snapshot — is still not shown to the wrong person.
 */
function ownerVisibilitySql(viewerUsername: string | undefined, params: unknown[], alias = ''): string {
  if (viewerUsername === undefined) return '';
  const column = alias ? `${alias}.` : '';
  params.push(viewerUsername);
  return `
      AND (${column}owner_username IS NULL OR ${column}owner_username = $${params.length})`;
}

/** Rows owned by exactly this user, and nothing else — the personal drive. */
function ownedOnlySql(ownedBy: string, params: unknown[], alias = ''): string {
  const column = alias ? `${alias}.` : '';
  params.push(ownedBy);
  return `
      AND ${column}owner_username = $${params.length}`;
}

function driveVisibilitySql(scope: DriveScope, params: unknown[], alias = ''): string {
  // The personal drive asks a different question from the shared one, so it gets
  // a different answer rather than a modified one. `ownedBy` wins outright: the
  // two are alternatives, not filters that stack.
  if (scope.ownedBy !== undefined) return ownedOnlySql(scope.ownedBy, params, alias);

  const viewerUsername = scope.viewerUsername;
  if (viewerUsername === undefined) return '';
  const column = alias ? `${alias}.` : '';

  const ownedByViewer = ownerVisibilitySql(viewerUsername, params, alias);
  params.push(USER_HOME_ROOT);
  const homeRoot = `$${params.length}`;
  params.push(`${USER_HOME_ROOT}/%`);
  const homeSubtree = `$${params.length}`;
  params.push(USER_HOME_ROOT.slice(1));
  const homeName = `$${params.length}`;

  return `${ownedByViewer}
      AND ${column}path <> ${homeRoot}
      AND ${column}path NOT LIKE ${homeSubtree}
      AND NOT (${column}type = 'folder' AND ${column}path = '/' AND ${column}name = ${homeName})`;
}

/**
 * Who a drive listing is for. Omit the username for an unrestricted read.
 *
 * `undefined` is spelled out rather than left to the optional marker because
 * the project compiles with `exactOptionalPropertyTypes`: callers decide the
 * viewer once and pass the same variable to every query, and that variable is
 * legitimately `string | undefined`.
 */
export interface DriveScope {
  /**
   * The shared space plus this user's own rows, with the personal subtree left
   * out. What the shared drive passes.
   */
  viewerUsername?: string | undefined;
  /** Only rows owned by this user. What the personal drive passes. */
  ownedBy?: string | undefined;
}

export async function countLiveFiles(groupId: string): Promise<number> {
  await ensureDiskDb();
  const rows = await query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL`, [groupId]);
  return Number(rows[0]?.count ?? 0);
}

// `starts_with`, not LIKE: in a LIKE pattern `_` and `%` are wildcards, so the
// subtree of `/a_b` also took in `/axb/...` — and a force-delete of one folder
// trashed the other, for the auto-purge to remove from Telegram 30 days later.
// The same trap is described at listOwnedSubtree.
function subtreePrefix(folderPath: string): string {
  return folderPath.endsWith('/') ? folderPath : `${folderPath}/`;
}

export async function getLiveChildCount(groupId: string, folderPath: string): Promise<number> {
  await ensureDiskDb();
  const rows = await query<{ count: number }>(
    'SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND deleted_at IS NULL AND (path = $2 OR starts_with(path, $3))',
    [groupId, folderPath, subtreePrefix(folderPath)]);
  return Number(rows[0]?.count ?? 0);
}

export async function getLiveChildIds(groupId: string, folderPath: string): Promise<number[]> {
  await ensureDiskDb();
  const rows = await query<{ id: number }>(
    'SELECT id FROM items WHERE group_id = $1 AND deleted_at IS NULL AND (path = $2 OR starts_with(path, $3))',
    [groupId, folderPath, subtreePrefix(folderPath)]);
  return rows.map(row => Number(row.id));
}

/**
 * Full rows for the ids that belong to this owner, and only those.
 *
 * The ownership condition is part of the query rather than a check on its
 * result. A personal write resolves the ids it was handed through here, and a
 * filter applied afterwards is one that a later edit can drop while the query
 * above it still looks correct.
 */
export async function getOwnedItemsByIds(
  groupId: string,
  ids: number[],
  owner: string,
): Promise<DiskIndexItem[]> {
  if (ids.length === 0) return [];
  await ensureDiskDb();
  const rows = await query<any>(
    `SELECT * FROM items
     WHERE group_id = $1 AND id = ANY($2::bigint[]) AND deleted_at IS NULL AND owner_username = $3`,
    [groupId, ids, owner]);
  return rows.map(deserializeRow);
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

export async function getGroupTotals(
  groupId: string,
  scope: DriveScope = {},
): Promise<{ totalCount: number; totalFileCount: number; totalSize: number }> {
  await ensureDiskDb();
  const params: unknown[] = [groupId];
  const visibility = driveVisibilitySql(scope, params);
  const rows = await query<{ totalcount: number; totalfilecount: number; totalsize: number }>(
    `
      SELECT
        COUNT(*) AS totalCount,
        COUNT(*) FILTER (WHERE type = 'file') AS totalFileCount,
        COALESCE(SUM(CASE WHEN type = 'file' THEN COALESCE(size, 0) ELSE 0 END), 0) AS totalSize
      FROM items
      WHERE group_id = $1 AND deleted_at IS NULL${visibility}
    `,
    params);
  const row = rows[0];
  return {
    totalCount: Number(row?.totalcount ?? 0),
    totalFileCount: Number(row?.totalfilecount ?? 0),
    totalSize: Number(row?.totalsize ?? 0),
  };
}

export async function countFolderItems(groupId: string, path: string, scope: DriveScope = {}): Promise<number> {
  await ensureDiskDb();
  const params: unknown[] = [groupId, path];
  const visibility = driveVisibilitySql(scope, params);
  const rows = await query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM items WHERE group_id = $1 AND deleted_at IS NULL AND path = $2${visibility}`,
    params);
  return Number(rows[0]?.count ?? 0);
}

/**
 * One page of a folder's direct children, folders first then files, each block
 * by name. The order is total, so paging cannot skip or repeat an item.
 */
export async function listFolderItems(
  groupId: string,
  path: string,
  options: { limit?: number; offset?: number } & DriveScope = {},
): Promise<DiskIndexItem[]> {
  await ensureDiskDb();
  const { limit, offset = 0 } = options;
  const params: unknown[] = [groupId, path];
  const visibility = driveVisibilitySql(options, params);

  let limitClause = 'LIMIT ALL';
  if (limit && limit > 0) {
    params.push(limit);
    limitClause = `LIMIT $${params.length}`;
  }
  params.push(offset);

  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 AND deleted_at IS NULL AND path = $2${visibility}
      ORDER BY (type = 'folder') DESC, lower(name) ASC, id ASC
      ${limitClause} OFFSET $${params.length}
    `,
    params);
  return rows.map(deserializeRow);
}

/**
 * File count and byte total for the given folders, counting everything nested
 * beneath each one.
 *
 * Written as "which ancestor does each file roll up into" rather than "which
 * files are under each folder", and the reason is cost. Matching every file
 * against every requested prefix means one subtree scan per tile on the page —
 * measured at three seconds for sixty folders over eighty thousand rows. Cutting
 * each file's path down to the depth being asked about instead aggregates the
 * whole page in one pass, at 180 ms for the same data.
 *
 * The folders are grouped by their own depth because that depth is what the path
 * is truncated to; a page lists the children of one directory, so in practice
 * there is exactly one group.
 *
 * The predecessor of this used the range `[folder || '/', folder || '0')`,
 * reasoning that '/' is 0x2F and '0' is 0x30. That holds for byte order and not
 * for this database's collation: under en_US.UTF-8 punctuation carries a
 * different weight, `/Book/src0` sorts *before* `/Book/src/inner`, and the upper
 * bound therefore cut every subtree off after its first level. Folder tiles were
 * showing a fraction of what they held — `/Book` reported 10 files and 6 GB
 * against the 39824 files and 166 GB actually beneath it.
 */
export async function getFolderStats(
  groupId: string,
  folderPaths: string[],
  scope: DriveScope = {},
): Promise<Map<string, { fileCount: number; folderSize: number }>> {
  const stats = new Map<string, { fileCount: number; folderSize: number }>();
  if (folderPaths.length === 0) return stats;
  await ensureDiskDb();
  for (const folderPath of folderPaths) stats.set(folderPath, { fileCount: 0, folderSize: 0 });

  const byDepth = new Map<number, string[]>();
  for (const folderPath of folderPaths) {
    const depth = folderPath.split('/').filter(Boolean).length;
    if (depth === 0) continue;
    byDepth.set(depth, [...(byDepth.get(depth) ?? []), folderPath]);
  }

  for (const [depth, paths] of byDepth) {
    const params: unknown[] = [groupId, paths, depth];
    const visibility = driveVisibilitySql(scope, params, 'i');
    const rows = await query<{ folder: string; filecount: number; foldersize: number }>(
      `
        SELECT '/' || array_to_string(p.parts[1:$3], '/') AS folder,
               COUNT(*) AS fileCount,
               COALESCE(SUM(COALESCE(i.size, 0)), 0) AS folderSize
        FROM items i,
             regexp_split_to_array(trim(both '/' from i.path), '/') AS p(parts)
        WHERE i.group_id = $1
          AND i.type = 'file'
          AND i.deleted_at IS NULL
          AND COALESCE(array_length(p.parts, 1), 0) >= $3
          AND ('/' || array_to_string(p.parts[1:$3], '/')) = ANY($2::text[])${visibility}
        GROUP BY 1
      `,
      params);
    for (const row of rows) {
      stats.set(row.folder, { fileCount: Number(row.filecount), folderSize: Number(row.foldersize) });
    }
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
export async function listGroupItems(groupId: string, scope: DriveScope = {}): Promise<DiskIndexItem[]> {
  await ensureDiskDb();
  const params: unknown[] = [groupId];
  const visibility = driveVisibilitySql(scope, params);
  const rows = await query<any>(
    `
      SELECT * FROM items
      WHERE group_id = $1 AND deleted_at IS NULL${visibility}
      ORDER BY (type = 'folder') DESC, lower(name) ASC, id ASC
    `,
    params);
  return rows.map(deserializeRow);
}

export async function listAllPaths(groupId: string, scope: DriveScope = {}): Promise<string[]> {
  await ensureDiskDb();
  const params: unknown[] = [groupId];
  const visibility = driveVisibilitySql(scope, params);
  const rows = await query<{ full_path: string }>(
    `
      SELECT DISTINCT CASE WHEN path = '/' THEN '/' || name ELSE path || '/' || name END AS full_path
      FROM items
      WHERE group_id = $1 AND deleted_at IS NULL AND type = 'folder'${visibility}
    `,
    params);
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
        OR ${chunkIdsContain('$2')}
      )
    `,
    [groupId, id]);
  // No LIMIT in the query, on purpose: with `LIMIT 1` the planner expects a
  // quick hit from a sequential scan and skips both indexes (measured: 15 ms
  // seq scan vs 0.2 ms BitmapOr over the primary key and idx_items_chunk_ids
  // on 20k rows). A message id belongs to one file, so at most a couple of rows
  // come back; the exact id wins over a chunk-list match.
  const row = rows.find(candidate => Number(candidate.id) === id) ?? rows[0];
  return row ? deserializeRow(row) : null;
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

/**
 * The library is the shared catalogue, so personal files are excluded from it
 * for everyone — the admin included, who still sees them in the drive under the
 * personal root. Without this a user's own book would be listed, categorised,
 * recommended and embedded as part of everybody's library.
 */
const SHARED_ONLY_SQL = 'owner_username IS NULL';

/**
 * A book plus the disk it came from.
 *
 * The disk is not part of `DiskIndexItem` on purpose: that type round-trips
 * through `serializeItem`, and a field the column list does not know about is
 * how `group_id` and five others once went to the database as NULL. It is
 * attached here instead, for the callers that list across disks and have to
 * label what they show.
 */
export type LibraryBook = DiskIndexFileItem & { groupId: string };

function toLibraryBook(row: any): LibraryBook | null {
  const item = deserializeRow(row);
  if (item.type !== 'file') return null;
  return { ...item, groupId: String(row.group_id) };
}

function bookWhere(scope: DiskScope, queryInput: BookQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = [diskScopeIds(scope)];
  let sql = `group_id = ANY($1::text[]) AND type = 'file' AND deleted_at IS NULL AND ${SHARED_ONLY_SQL} AND ${BOOK_FILTER_SQL}`;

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

export async function listBooks(scope: DiskScope, queryInput: BookQuery = {}): Promise<LibraryBook[]> {
  await ensureDiskDb();
  const { sql, params } = bookWhere(scope, queryInput);
  const hasLimit = Boolean(queryInput.limit && queryInput.limit > 0);
  if (hasLimit) params.push(queryInput.limit);
  const limitClause = hasLimit ? `LIMIT $${params.length}` : 'LIMIT ALL';
  params.push(queryInput.offset ?? 0);

  const rows = await query<any>(
    `SELECT * FROM items WHERE ${sql} ORDER BY ${bookOrderBy(queryInput)} ${limitClause} OFFSET $${params.length}`,
    params);
  return rows.map(toLibraryBook).filter((item): item is LibraryBook => item !== null);
}

/** Specific books by id — lets a link carry one book, whatever page it is on. */
export async function listBooksByIds(scope: DiskScope, ids: number[]): Promise<LibraryBook[]> {
  if (ids.length === 0) return [];
  await ensureDiskDb();
  // Ids are unique per disk, not globally, so the same id can name a different
  // book on each disk in scope. Both are returned; the caller labels them.
  const rows = await query<any>(
    `SELECT * FROM items WHERE group_id = ANY($1::text[]) AND id = ANY($2::bigint[])
       AND type = 'file' AND deleted_at IS NULL AND ${SHARED_ONLY_SQL}`,
    [diskScopeIds(scope), ids]);
  return rows.map(toLibraryBook).filter((item): item is LibraryBook => item !== null);
}

export async function countBooks(scope: DiskScope, queryInput: BookQuery = {}): Promise<number> {
  await ensureDiskDb();
  const { sql, params } = bookWhere(scope, queryInput);
  const rows = await query<{ count: number }>(`SELECT COUNT(*) AS count FROM items WHERE ${sql}`, params);
  return Number(rows[0]?.count ?? 0);
}

/**
 * Counters for the category sidebar and the header line. Deliberately over the
 * whole library rather than the current query.
 */
export async function getBookFacets(scope: DiskScope): Promise<BookFacets> {
  await ensureDiskDb();
  const { sql, params } = bookWhere(scope, {});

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
 * Which target lacks which source file. `$1` is the source group, `$2` the
 * target group ids; the CTE leaves `missing(id, gid)`, one row per source file
 * and target that holds no copy of it.
 *
 * A copy is identified by its backup link, `source_group_id` and
 * `source_message_id`. Path, name, size and type used to be an identity as
 * well, and they are not one: two different files of one size under one name —
 * the book indexer names files after the title it reads, and four textbooks
 * become `Бухгалтерский учет.epub` — shared a single copy between them, so the
 * second was never backed up. Matching by name is kept only for legacy copies
 * that carry no link at all, and even then a copy answers for one source file:
 * the n-th unlinked source file of a name, size and type is covered only if the
 * target holds at least n linkless copies of them.
 *
 * Per target, not across them. `t.group_id = ANY(targets)` inside one NOT
 * EXISTS made a file present in any target count as present in all, so a second
 * target added to an existing backup was never filled.
 *
 * Shared by the copy run and the drive's "not backed up yet" count on purpose:
 * the two drifting apart is the bug this predicate was extracted to end — the
 * banner used to replay the last run's own counters, so a run that believed
 * 37449 files were already copied reported nothing outstanding, while the index
 * it had just corrected said 37966 were missing. Nothing here is about metadata
 * either: drift is getBackupMetadataDriftItems' business, and counting it as
 * "missing" once re-uploaded the same file on every run.
 *
 * Anti-joins and window functions rather than one join with an OR: the OR form
 * leaves the planner unable to use an index, and matching forty thousand files
 * then takes minutes.
 */
const BACKUP_MISSING_CTE = `
  targets AS (
    SELECT DISTINCT unnest($2::text[]) AS gid
  ),
  unlinked AS (
    SELECT s.id, s.path, s.name, COALESCE(s.size, 0) AS size, COALESCE(s.mime_type, '') AS mime, tg.gid
    FROM items s
    CROSS JOIN targets tg
    WHERE s.group_id = $1 AND s.type = 'file' AND s.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM items t
        WHERE t.group_id = tg.gid AND t.type = 'file' AND t.deleted_at IS NULL
          AND t.source_group_id = $1 AND t.source_message_id = s.id
      )
  ),
  ranked AS (
    SELECT u.id, u.gid, u.path, u.name, u.size, u.mime,
           row_number() OVER (PARTITION BY u.gid, u.path, u.name, u.size, u.mime ORDER BY u.id) AS rn
    FROM unlinked u
  ),
  legacy AS (
    SELECT t.group_id AS gid, t.path, t.name, COALESCE(t.size, 0) AS size, COALESCE(t.mime_type, '') AS mime,
           COUNT(*) AS copies
    FROM items t
    WHERE t.group_id IN (SELECT gid FROM targets) AND t.type = 'file' AND t.deleted_at IS NULL
      AND (t.source_group_id IS NULL OR t.source_message_id IS NULL)
    GROUP BY t.group_id, t.path, t.name, COALESCE(t.size, 0), COALESCE(t.mime_type, '')
  ),
  missing AS (
    SELECT r.id, r.gid
    FROM ranked r
    LEFT JOIN legacy l
      ON l.gid = r.gid AND l.path = r.path AND l.name = r.name AND l.size = r.size AND l.mime = r.mime
    WHERE r.rn > COALESCE(l.copies, 0)
  )
`;

/** A source file and the targets that hold no copy of it. */
export interface BackupCandidate {
  item: DiskIndexFileItem;
  missingTargets: string[];
}

export async function getBackupCandidateItems(
  sourceGroupId: string,
  targetGroupIds: string[],
): Promise<BackupCandidate[]> {
  if (targetGroupIds.length === 0) return [];
  await ensureDiskDb();

  const rows = await query<any>(
    `
      WITH ${BACKUP_MISSING_CTE}
      SELECT s.*, m.missing_targets
      FROM items s
      JOIN (
        SELECT id, array_agg(gid ORDER BY gid) AS missing_targets FROM missing GROUP BY id
      ) m ON m.id = s.id
      WHERE s.group_id = $1
      ORDER BY s.path ASC, s.date ASC, s.id ASC
    `,
    [sourceGroupId, targetGroupIds]);

  const candidates: BackupCandidate[] = [];
  for (const row of rows) {
    const item = deserializeRow(row);
    if (item.type !== 'file') continue;
    const missingTargets = (row as { missing_targets?: unknown }).missing_targets;
    candidates.push({
      item,
      missingTargets: Array.isArray(missingTargets) ? missingTargets.map(String) : [],
    });
  }
  return candidates;
}

/**
 * How much of a source is missing from at least one of its targets, without
 * reading the rows.
 *
 * The full candidate list is tens of thousands of rows and every one of them
 * gets deserialized; a screen that only needs the number must not pay for that.
 */
export async function countBackupCandidates(
  sourceGroupId: string,
  targetGroupIds: string[],
): Promise<{ files: number; bytes: number }> {
  if (targetGroupIds.length === 0) return { files: 0, bytes: 0 };
  await ensureDiskDb();

  const rows = await query<{ files: number; bytes: number }>(
    `
      WITH ${BACKUP_MISSING_CTE}
      SELECT COUNT(*) AS files, COALESCE(SUM(COALESCE(s.size, 0)), 0) AS bytes
      FROM items s
      WHERE s.group_id = $1 AND s.id IN (SELECT id FROM missing)
    `,
    [sourceGroupId, targetGroupIds]);

  const row = rows[0];
  return { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) };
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
  OR COALESCE(t.owner_username, '') <> COALESCE(s.owner_username, '')
`;

/**
 * Copies already present in a target whose descriptive fields have drifted from
 * the source. These need a metadata sync, never a re-upload — the bytes in
 * Telegram are already correct.
 *
 * Copies are paired with their source exactly as BACKUP_MISSING_CTE pairs them:
 * by the backup link, or — for a linkless legacy copy — as the n-th copy of a
 * name, size and type to the n-th unlinked source file of them. Matching every
 * same-named copy to every same-named source, as before, reported one copy
 * against two sources; the sync wrote the link of whichever came last, and the
 * next run, finding the other source uncovered, moved it back.
 */
export async function getBackupMetadataDriftItems(
  sourceGroupId: string,
  targetGroupIds: string[],
): Promise<BackupMetadataDrift[]> {
  if (targetGroupIds.length === 0) return [];
  await ensureDiskDb();
  const drift: BackupMetadataDrift[] = [];

  for (const targetGroupId of targetGroupIds) {
    const rows = await query<any>(
      `
        WITH linked AS (
          SELECT s.id AS sid, t.id AS tid
          FROM items s
          JOIN items t
            ON t.group_id = $2 AND t.type = 'file' AND t.deleted_at IS NULL
           AND t.source_group_id = $1 AND t.source_message_id = s.id
          WHERE s.group_id = $1 AND s.type = 'file' AND s.deleted_at IS NULL
        ),
        src AS (
          SELECT s.id, s.path, s.name, COALESCE(s.size, 0) AS size, COALESCE(s.mime_type, '') AS mime,
                 row_number() OVER (
                   PARTITION BY s.path, s.name, COALESCE(s.size, 0), COALESCE(s.mime_type, '') ORDER BY s.id
                 ) AS rn
          FROM items s
          WHERE s.group_id = $1 AND s.type = 'file' AND s.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM linked l WHERE l.sid = s.id)
        ),
        tgt AS (
          SELECT t.id, t.path, t.name, COALESCE(t.size, 0) AS size, COALESCE(t.mime_type, '') AS mime,
                 row_number() OVER (
                   PARTITION BY t.path, t.name, COALESCE(t.size, 0), COALESCE(t.mime_type, '') ORDER BY t.id
                 ) AS rn
          FROM items t
          WHERE t.group_id = $2 AND t.type = 'file' AND t.deleted_at IS NULL
            AND (t.source_group_id IS NULL OR t.source_message_id IS NULL)
        ),
        pairs AS (
          SELECT sid, tid FROM linked
          UNION
          SELECT src.id, tgt.id FROM src JOIN tgt USING (path, name, size, mime, rn)
        )
        SELECT to_jsonb(s) AS source, to_jsonb(t) AS target
        FROM pairs p
        JOIN items s ON s.group_id = $1 AND s.id = p.sid
        JOIN items t ON t.group_id = $2 AND t.id = p.tid
        WHERE (${DRIFT_PREDICATE})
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

/**
 * The copy of one source file in one target, or null.
 *
 * The backup link first. Without one, a linkless legacy copy of the same path,
 * name, size and type — but paired the way BACKUP_MISSING_CTE pairs them, so a
 * copy that already answers for another source file is not handed out twice.
 */
export async function findBackupTargetItem(
  sourceGroupId: string,
  targetGroupId: string,
  source: Pick<DiskIndexFileItem, 'id' | 'filename' | 'path' | 'size' | 'mimeType'>,
): Promise<DiskIndexFileItem | null> {
  await ensureDiskDb();
  const linked = await query<Record<string, unknown>>(
    `
      SELECT * FROM items
      WHERE group_id = $2 AND type = 'file' AND deleted_at IS NULL
        AND source_group_id = $1 AND source_message_id = $3
      ORDER BY id
      LIMIT 1
    `,
    [sourceGroupId, targetGroupId, source.id]);

  const legacy = linked[0] !== undefined ? [] : await query<Record<string, unknown>>(
    `
      WITH src AS (
        SELECT s.id, row_number() OVER (ORDER BY s.id) AS rn
        FROM items s
        WHERE s.group_id = $1 AND s.type = 'file' AND s.deleted_at IS NULL
          AND s.path = $4 AND s.name = $5 AND COALESCE(s.size, 0) = $6 AND COALESCE(s.mime_type, '') = $7
          AND NOT EXISTS (
            SELECT 1 FROM items t
            WHERE t.group_id = $2 AND t.type = 'file' AND t.deleted_at IS NULL
              AND t.source_group_id = $1 AND t.source_message_id = s.id
          )
      ),
      tgt AS (
        SELECT t.*, row_number() OVER (ORDER BY t.id) AS rn
        FROM items t
        WHERE t.group_id = $2 AND t.type = 'file' AND t.deleted_at IS NULL
          AND t.path = $4 AND t.name = $5 AND COALESCE(t.size, 0) = $6 AND COALESCE(t.mime_type, '') = $7
          AND (t.source_group_id IS NULL OR t.source_message_id IS NULL)
      )
      SELECT tgt.* FROM tgt JOIN src ON src.rn = tgt.rn WHERE src.id = $3
    `,
    [sourceGroupId, targetGroupId, source.id, source.path, source.filename, source.size ?? 0, source.mimeType ?? '']);

  const row = linked[0] ?? legacy[0];
  if (row === undefined) return null;
  const item = deserializeRow(row);
  return item.type === 'file' ? item : null;
}

/**
 * Every folder path a group's rows imply: the paths its items sit in, plus the
 * paths its own folder rows name.
 *
 * A backup mirrors a structure, not just a pile of files, and this is the
 * structure — read from the rows themselves so it stays true whether the
 * folders were created by hand, by an upload or by a rebuild.
 */
const REQUIRED_FOLDER_PATHS_SQL = `
  SELECT DISTINCT path AS full_path
    FROM items
   WHERE group_id = $1 AND deleted_at IS NULL AND path <> '/'
  UNION
  SELECT DISTINCT CASE WHEN path = '/' THEN '/' || name ELSE path || '/' || name END AS full_path
    FROM items
   WHERE group_id = $1 AND type = 'folder' AND deleted_at IS NULL
`;

export async function listRequiredFolderPaths(groupId: string): Promise<string[]> {
  await ensureDiskDb();
  const rows = await query<{ full_path: string }>(REQUIRED_FOLDER_PATHS_SQL, [groupId]);
  return rows.map(row => row.full_path).filter(Boolean);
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
  owner?: string;
  sourceGroupId?: string;
  sourceMessageId?: number;
  totalChunks?: number;
}): Promise<void> {
  await ensureDiskDb();
  await query(
    `
      INSERT INTO rebuild_chunks (
        group_id, upload_id, chunk_index, msg_id, filename, path, size, mime_type, date,
        description, author, year, cover_url, category, tags, is_broken, owner_username,
        source_group_id, source_message_id, total_chunks
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
      ON CONFLICT (group_id, upload_id, chunk_index) DO UPDATE SET
        total_chunks = EXCLUDED.total_chunks,
        msg_id = EXCLUDED.msg_id, filename = EXCLUDED.filename, path = EXCLUDED.path,
        size = EXCLUDED.size, mime_type = EXCLUDED.mime_type, date = EXCLUDED.date,
        description = EXCLUDED.description, author = EXCLUDED.author, year = EXCLUDED.year,
        cover_url = EXCLUDED.cover_url, category = EXCLUDED.category, tags = EXCLUDED.tags,
        is_broken = EXCLUDED.is_broken, owner_username = EXCLUDED.owner_username,
        source_group_id = EXCLUDED.source_group_id, source_message_id = EXCLUDED.source_message_id
    `,
    [
      groupId, chunk.uploadId, chunk.chunkIndex, chunk.msgId, chunk.filename, chunk.path,
      chunk.size, chunk.mimeType, chunk.date, chunk.description ?? null, chunk.author ?? null,
      chunk.year ?? null, chunk.coverUrl ?? null, chunk.category ?? null,
      chunk.tags ? JSON.stringify(chunk.tags) : null, chunk.isBroken ? 1 : 0,
      chunk.owner ?? null, chunk.sourceGroupId ?? null, chunk.sourceMessageId ?? null,
      Number.isInteger(chunk.totalChunks) ? chunk.totalChunks : null,
    ]);
}

/** A chunked upload whose parts did not all turn up during a rebuild. */
export interface IncompleteRebuildUpload {
  uploadId: string;
  filename: string;
  path: string;
  found: number;
  expected: number | null;
}

/**
 * Turns the collected parts into one chunked file per upload — complete uploads
 * only, and returns the ones that were not.
 *
 * A set counts as complete when its indexes run 0..n-1 without a gap and, where
 * the captions say how many parts there were, n is that number. Every set used
 * to be accepted: a copy that failed or was paused half way, or an abandoned
 * upload, came out of a rebuild as a file with the full original size and half
 * its bytes — and the dedupe, keeping the lowest id, then preferred it over the
 * complete copy and deleted that one.
 */
export async function processRebuildChunks(groupId: string): Promise<IncompleteRebuildUpload[]> {
  await ensureDiskDb();
  return withTransaction(async client => {
    const incomplete = await client.query<{
      upload_id: string; filename: string; path: string; found: string; expected: number | null;
    }>(
      `
        SELECT upload_id, MIN(filename) AS filename, MIN(path) AS path,
               COUNT(*) AS found, MAX(total_chunks) AS expected
        FROM rebuild_chunks WHERE group_id = $1
        GROUP BY upload_id
        HAVING NOT (${COMPLETE_CHUNK_SET_SQL})
      `,
      [groupId]);

    await client.query(
      `
        INSERT INTO items (
          id, group_id, type, name, path, size, mime_type, date,
          description, author, year, cover_url, category, is_chunked, chunk_ids,
          source_group_id, source_message_id, tags, is_broken, owner_username
        )
        SELECT
          first.msg_id, $1, 'file', first.filename, first.path, first.size, first.mime_type, first.date,
          first.description, first.author, first.year, first.cover_url, first.category, 1,
          to_jsonb(parts.chunk_ids)::text,
          first.source_group_id, first.source_message_id, first.tags, first.is_broken, first.owner_username
        FROM (
          SELECT upload_id, array_agg(msg_id ORDER BY chunk_index) AS chunk_ids
          FROM rebuild_chunks WHERE group_id = $1 GROUP BY upload_id
          HAVING ${COMPLETE_CHUNK_SET_SQL}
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
          chunk_ids = EXCLUDED.chunk_ids, tags = EXCLUDED.tags, is_broken = EXCLUDED.is_broken,
          owner_username = EXCLUDED.owner_username,
          source_group_id = EXCLUDED.source_group_id, source_message_id = EXCLUDED.source_message_id
      `,
      [groupId]);
    await client.query('DELETE FROM rebuild_chunks WHERE group_id = $1', [groupId]);

    return incomplete.rows.map(row => ({
      uploadId: row.upload_id,
      filename: row.filename,
      path: row.path,
      found: Number(row.found),
      expected: row.expected === null ? null : Number(row.expected),
    }));
  });
}

/** Aggregate condition for one upload's parts: 0..n-1 with no gap, n as announced. */
const COMPLETE_CHUNK_SET_SQL = `
  MIN(chunk_index) = 0
  AND MAX(chunk_index) = COUNT(*) - 1
  AND (MAX(total_chunks) IS NULL OR MAX(total_chunks) = COUNT(*))
`;

/**
 * COMPLETE_CHUNK_SET_SQL for parts collected outside the database — the same
 * rule, so a reindex accepts exactly the files a rebuild would. A repeated index
 * counts once in the SQL's MAX but twice in its COUNT, so it fails there; it
 * fails here too.
 */
export function isCompleteChunkSet(chunkIndexes: number[], expected: number | null | undefined): boolean {
  if (chunkIndexes.length === 0) return false;
  const sorted = [...chunkIndexes].sort((a, b) => a - b);
  if (sorted.some((index, position) => index !== position)) return false;
  return expected === null || expected === undefined || expected === sorted.length;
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

/**
 * An id for a folder the in-memory index invents so a listing can show it.
 *
 * Display only. These hashes collide, and when they were written to the table
 * the collisions failed whole upserts and renamed unrelated folders; nothing
 * writes them any more — insertItemRows turns a folder carrying one into its
 * path, which gets a sequence id. With the write layer keeping a row for every
 * folder, rowsToDiskIndex should rarely need to invent one at all.
 */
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

/**
 * Flattens an in-memory index back into rows. Folders rowsToDiskIndex invented
 * come along with their hash ids; the write path does not store those ids (see
 * insertItemRows) but does give each such folder a real row by its path.
 */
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
      group_id: groupId,
      type: item.type,
      name: item.name,
      path: item.path,
      size: null,
      mime_type: null,
      date: item.date,
      description: null,
      author: null,
      year: null,
      cover_url: null,
      category: null,
      is_chunked: 0,
      chunk_ids: null,
      source_group_id: null,
      source_message_id: null,
      tags: null,
      is_broken: 0,
      owner_username: item.owner ?? null,
    };
  }

  return {
    id: item.id,
    group_id: groupId,
    type: item.type,
    name: item.filename,
    path: item.path,
    size: item.size,
    mime_type: item.mimeType,
    date: item.date,
    description: item.description ?? null,
    author: item.author ?? null,
    year: item.year ?? null,
    cover_url: item.coverUrl ?? null,
    category: item.category ?? null,
    is_chunked: item.isChunked ? 1 : 0,
    chunk_ids: item.chunkIds ? JSON.stringify(item.chunkIds) : null,
    source_group_id: item.sourceGroupId ?? null,
    source_message_id: item.sourceMessageId ?? null,
    tags: item.tags?.length ? JSON.stringify(item.tags) : null,
    is_broken: item.isBroken ? 1 : 0,
    owner_username: item.owner ?? null,
  };
}

/**
 * The `chunk_ids` column as message ids, or undefined when it holds none.
 *
 * Never throws. The column is written by this code as a JSON array, but a group
 * restored from its Telegram snapshot brings back whatever the snapshot held,
 * and a bare JSON.parse here turned one malformed row into a 500 for the whole
 * folder it sits in. Unreadable values read as "no chunk list", the same thing
 * the chunk-id index (CHUNK_IDS_JSONB_SQL) makes of them.
 */
export function parseChunkIdsColumn(raw: unknown): number[] | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const ids = parsed.map(Number).filter(Number.isSafeInteger);
  return ids.length > 0 ? ids : undefined;
}

function chunkIdsField(raw: unknown): { chunkIds?: number[] } {
  const chunkIds = parseChunkIdsColumn(raw);
  return chunkIds !== undefined ? { chunkIds } : {};
}

function deserializeRow(row: any): DiskIndexItem {
  if (row.type === 'folder') {
    return {
      id: row.id,
      type: 'folder',
      name: row.name,
      path: row.path,
      date: row.date,
      owner: row.owner_username ?? undefined,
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
    ...chunkIdsField(row.chunk_ids),
    sourceGroupId: row.source_group_id ?? undefined,
    sourceMessageId: row.source_message_id ?? undefined,
    owner: row.owner_username ?? undefined,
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
           AND ${SHARED_ONLY_SQL}
         ORDER BY id`,
        [groupId, ids])
    : query<any>(
        `SELECT ${columns} FROM items
         WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND ${SHARED_ONLY_SQL}
         ORDER BY id`,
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
    await lockGroupFolders(client, groupId);

    // Hash-id folders from older snapshots are not restored as rows: their ids
    // collide, and the second of two colliding folders was silently dropped by
    // the primary key. ensureGroupFolderRows below gives every folder the
    // restored rows need a sequence id instead.
    const restorable = rows.filter(row => {
      const fields = row as Record<string, unknown>;
      return fields['type'] !== 'folder' || isWritableFolderId(Number(fields['id']));
    });
    for (let offset = 0; offset < restorable.length; offset += SQL_PARAM_BATCH) {
      const chunk = restorable.slice(offset, offset + SQL_PARAM_BATCH);
      const values: unknown[] = [];
      const columns = [...ITEM_COLUMNS, 'deleted_at'];
      const tuples = chunk.map((row, index) => {
        const base = index * columns.length;
        for (const column of columns) values.push(column === 'group_id' ? groupId : row[column] ?? null);
        return `(${columns.map((_, k) => `$${base + k + 1}`).join(', ')})`;
      }).join(', ');
      // No conflict target: besides the primary key this has to skip a second
      // live folder in one place (a snapshot taken before the folder index
      // existed may hold one), not fail the whole restore over it.
      await client.query(
        `INSERT INTO items (${columns.join(', ')}) VALUES ${tuples} ON CONFLICT DO NOTHING`,
        values);
    }

    // Restored sequence ids may be ahead of this database's sequence (a restore
    // into a fresh database); move it past them before handing out more.
    await client.query(SYNC_VIRTUAL_FOLDER_SEQUENCE_SQL);
    const required = await rowsOf<{ full_path: string }>(client, REQUIRED_FOLDER_PATHS_SQL, [groupId]);
    await ensureFolderRowsTx(client, groupId, required.map(row => row.full_path));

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
