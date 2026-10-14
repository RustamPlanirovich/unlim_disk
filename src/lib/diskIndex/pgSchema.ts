import { ensureSchema, query } from '@/lib/pg/client';
import { createLogger } from '@/lib/logger';

const logger = createLogger('disk-index-pg');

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

  logger.info('Disk index schema ready');
}

export function ensureDiskIndexSchema(): Promise<void> {
  return ensureSchema('disk-index', migrate);
}
