import { ensureSchema, query } from '@/lib/pg/client';
import { createLogger } from '@/lib/logger';

const logger = createLogger('disk-index-pg');

/**
 * Where ids come from for folder rows that no Telegram message stands behind.
 *
 * Such a folder used to take a 32-bit string hash of its path, negated. Hashes
 * collide: two paths with one id in a single batch made Postgres refuse the
 * whole upsert ("ON CONFLICT DO UPDATE cannot affect row a second time") and
 * failed every backup run, and a path landing on an existing folder's id quietly
 * renamed and moved that folder instead of adding a new one.
 *
 * A sequence cannot collide with itself. It counts down from one below the old
 * hash range [-2^31, -1], so it never meets a hash id already in the table, and
 * it stays negative, so it never meets a real message id. The floor is
 * -(2^53 - 1): `bigint` is parsed with Number() on the way in (see pg/client),
 * and every id has to survive that exactly.
 */
export const VIRTUAL_FOLDER_ID_SEQUENCE = 'items_virtual_folder_id_seq';
export const VIRTUAL_FOLDER_ID_START = -2147483649;
const VIRTUAL_FOLDER_ID_MIN = -9007199254740991;

/**
 * One live folder per (group, parent path, name).
 *
 * Partial, so the trash may hold any number of folders that once had a name, and
 * so files — which may legitimately share a name in a folder — are not affected.
 */
export const FOLDER_UNIQUE_INDEX = 'idx_items_folder_unique';

/**
 * Moves the sequence below every id it could have handed out before.
 *
 * The sequence lives in this database and the rows can arrive from elsewhere: a
 * group restored from its Telegram snapshot into a fresh database brings back
 * folder ids from the old sequence, which the new one would hand out again and
 * then lose to the primary key. Harmless when the sequence is already ahead.
 */
export const SYNC_VIRTUAL_FOLDER_SEQUENCE_SQL = `
  SELECT setval('${VIRTUAL_FOLDER_ID_SEQUENCE}', existing.floor_id - 1, false)
  FROM (SELECT MIN(id) AS floor_id FROM items WHERE id <= ${VIRTUAL_FOLDER_ID_START}) existing,
       (SELECT CASE WHEN is_called THEN last_value - 1 ELSE last_value END AS next_id
          FROM ${VIRTUAL_FOLDER_ID_SEQUENCE}) seq
  WHERE existing.floor_id IS NOT NULL AND seq.next_id >= existing.floor_id
`;

/**
 * Creates FOLDER_UNIQUE_INDEX when the data allows it, and never throws.
 *
 * This runs at server start against data nobody has looked at, and duplicates
 * are known to exist: the hash ids above, and folders a rebuild found twice. A
 * failed migration takes the whole index down with it, so a refusal here is a
 * warning, not an error. Without the index the code still holds: every writer
 * of folder rows takes a per-group advisory lock and checks before it inserts
 * (see db.ts); the index is what makes a missed check fail loudly instead of
 * putting the same folder in a listing twice.
 *
 * Before creating it, duplicates are collapsed where that is safe: a row with a
 * non-positive id has no Telegram message behind it, so among folders sharing a
 * place every such row but one is deleted — and none at all survives next to a
 * real folder. Real folder messages are never touched: if two of them share a
 * place, there is no way to tell from here which one the owner meant, so the
 * index is left out and the duplicates are logged for a person to resolve.
 */
async function ensureFolderUniqueIndex(): Promise<void> {
  try {
    const present = await query<{ present: boolean }>('SELECT to_regclass($1) IS NOT NULL AS present', [FOLDER_UNIQUE_INDEX]);
    if (present[0]?.present === true) return;

    // Real folders first, then the lowest id. The lowest is arbitrary among hash
    // ids, but it is the same answer on every server, and sequence ids — the
    // current scheme — sort below every hash id.
    const collapsed = await query<{ id: number }>(`
      DELETE FROM items i
      USING (
        SELECT group_id, id,
               row_number() OVER (PARTITION BY group_id, path, name ORDER BY (id > 0) DESC, id ASC) AS rn
        FROM items
        WHERE type = 'folder' AND deleted_at IS NULL
      ) ranked
      WHERE i.group_id = ranked.group_id AND i.id = ranked.id
        AND ranked.rn > 1 AND ranked.id <= 0
      RETURNING i.id
    `);
    if (collapsed.length > 0) {
      logger.info('Collapsed duplicate virtual folder rows', { deleted: collapsed.length });
    }

    const remaining = await query<{ group_id: string; path: string; name: string; copies: number; places: number }>(`
      SELECT group_id, path, name, COUNT(*) AS copies, COUNT(*) OVER () AS places
      FROM items
      WHERE type = 'folder' AND deleted_at IS NULL
      GROUP BY group_id, path, name
      HAVING COUNT(*) > 1
      ORDER BY group_id, path, name
      LIMIT 20
    `);
    if (remaining.length > 0) {
      logger.warn('Folder uniqueness index NOT created: real folder messages share a place', {
        places: Number(remaining[0]?.places ?? remaining.length),
        examples: remaining.map(row => ({ groupId: row.group_id, path: row.path, name: row.name, copies: Number(row.copies) })),
        hint: 'Delete or rename the extra folders; the index is retried on the next start.',
      });
      return;
    }

    await query(`
      CREATE UNIQUE INDEX IF NOT EXISTS ${FOLDER_UNIQUE_INDEX}
      ON items (group_id, path, name)
      WHERE type = 'folder' AND deleted_at IS NULL
    `);
    logger.info('Folder uniqueness index created');
  } catch (error) {
    // A writer racing the check above, or anything else: the next start tries
    // again, and the code does not depend on the index being there.
    logger.warn('Folder uniqueness index could not be created', {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The library index: one row per file or folder the group holds.
 *
 * Kept alongside `books` in the same database on purpose. The two describe the
 * same files from different angles, and while they lived in separate SQLite
 * files anything learned by one had to be copied into the other by hand — that
 * is what the metadata mirror exists to paper over. Sharing a database is the
 * first step to not needing it.
 *
 * The composite key `(group_id, id)` is carried over as-is: Telegram message
 * ids are unique per group, not globally, and two groups holding the same file
 * is normal here.
 */
async function migrate(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS items (
      id bigint NOT NULL,
      group_id text NOT NULL,
      type text NOT NULL,
      name text NOT NULL,
      path text NOT NULL,
      size bigint,
      mime_type text,
      date bigint,
      description text,
      author text,
      year text,
      cover_url text,
      category text,
      is_chunked integer DEFAULT 0,
      chunk_ids text,
      source_group_id text,
      source_message_id bigint,
      deleted_at bigint,
      tags text,
      is_broken integer DEFAULT 0,
      owner_username text,
      PRIMARY KEY (group_id, id)
    )
  `);
  // The column is listed above for a fresh database and added here for one that
  // already exists — `CREATE TABLE IF NOT EXISTS` does neither on its own.
  await query(`ALTER TABLE items ADD COLUMN IF NOT EXISTS owner_username text`);
  // The library lists a folder at a time and hides deleted rows; the drive
  // pages through a whole group. Both are covered here.
  await query(`CREATE INDEX IF NOT EXISTS idx_items_group_path ON items (group_id, path) WHERE deleted_at IS NULL`);
  await query(`CREATE INDEX IF NOT EXISTS idx_items_group_type ON items (group_id, type) WHERE deleted_at IS NULL`);
  await query(`CREATE INDEX IF NOT EXISTS idx_items_group_deleted ON items (group_id, deleted_at)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_items_name_lower ON items (group_id, lower(name))`);
  // Personal storage asks two questions: "what is in this user's folder" and
  // "how much does this user hold". Both are answered from this index, and it
  // stays small because the shared space — the overwhelming majority of rows —
  // is excluded from it entirely.
  await query(`
    CREATE INDEX IF NOT EXISTS idx_items_owner ON items (owner_username, path)
    WHERE deleted_at IS NULL AND owner_username IS NOT NULL
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS favorites (
      group_id text NOT NULL,
      item_id bigint NOT NULL,
      username text NOT NULL,
      added_at bigint NOT NULL,
      PRIMARY KEY (group_id, item_id, username)
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS disk_meta (
      group_id text PRIMARY KEY,
      index_message_id bigint,
      updated_at bigint
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS rebuild_chunks (
      group_id text NOT NULL,
      upload_id text NOT NULL,
      chunk_index integer NOT NULL,
      msg_id bigint NOT NULL,
      filename text NOT NULL,
      path text NOT NULL,
      size bigint NOT NULL,
      mime_type text NOT NULL,
      date bigint NOT NULL,
      description text,
      author text,
      year text,
      cover_url text,
      category text,
      tags text,
      is_broken integer NOT NULL,
      owner_username text,
      PRIMARY KEY (group_id, upload_id, chunk_index)
    )
  `);
  await query(`ALTER TABLE rebuild_chunks ADD COLUMN IF NOT EXISTS owner_username text`);
  // The backup link a copy's caption now carries. Without these the assembled
  // chunked file came out of a rebuild with no link at all, and a rename on the
  // source turned it into a second copy in the group.
  await query(`ALTER TABLE rebuild_chunks ADD COLUMN IF NOT EXISTS source_group_id text`);
  await query(`ALTER TABLE rebuild_chunks ADD COLUMN IF NOT EXISTS source_message_id bigint`);
  // How many parts the upload was cut into, from the chunk caption. Without it
  // a rebuild could not tell a complete file from the first half of one.
  await query(`ALTER TABLE rebuild_chunks ADD COLUMN IF NOT EXISTS total_chunks integer`);
  // Quotas live in this database rather than next to the user accounts in
  // SQLite for one reason: a reservation has to be released in the same
  // transaction that inserts the finished file's row. Two databases cannot do
  // that, and any gap between the two writes is a leaked or a double-counted
  // reservation.
  await query(`
    CREATE TABLE IF NOT EXISTS user_quotas (
      username text PRIMARY KEY,
      limit_bytes bigint NOT NULL,
      group_id text NOT NULL,
      created_at bigint NOT NULL,
      updated_at bigint NOT NULL
    )
  `);
  // One row per upload in flight. Without it a user could open any number of
  // parallel sessions that each pass the check on their own and together blow
  // through the limit — nothing is written to `items` until finalize, so usage
  // alone cannot see them coming.
  await query(`
    CREATE TABLE IF NOT EXISTS quota_reservations (
      upload_id text PRIMARY KEY,
      username text NOT NULL,
      bytes bigint NOT NULL,
      created_at bigint NOT NULL,
      expires_at bigint NOT NULL
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_quota_reservations_username ON quota_reservations (username)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_quota_reservations_expires ON quota_reservations (expires_at)`);

  await query(`
    CREATE SEQUENCE IF NOT EXISTS ${VIRTUAL_FOLDER_ID_SEQUENCE} AS bigint
      INCREMENT BY -1
      MINVALUE ${VIRTUAL_FOLDER_ID_MIN}
      MAXVALUE ${VIRTUAL_FOLDER_ID_START}
      START WITH ${VIRTUAL_FOLDER_ID_START}
      NO CYCLE
  `);
  try {
    await query(SYNC_VIRTUAL_FOLDER_SEQUENCE_SQL);
  } catch (error) {
    // Only a head start: an id the sequence repeats is caught at insert time.
    logger.warn('Virtual folder id sequence could not be synced', {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  await ensureFolderUniqueIndex();

  logger.info('Disk index schema ready');
}

export function ensureDiskIndexSchema(): Promise<void> {
  return ensureSchema('disk-index', migrate);
}
