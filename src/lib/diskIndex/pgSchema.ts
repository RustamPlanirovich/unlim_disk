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
      PRIMARY KEY (group_id, id)
    )
  `);
  // The library lists a folder at a time and hides deleted rows; the drive
  // pages through a whole group. Both are covered here.
  await query(`CREATE INDEX IF NOT EXISTS idx_items_group_path ON items (group_id, path) WHERE deleted_at IS NULL`);
  await query(`CREATE INDEX IF NOT EXISTS idx_items_group_type ON items (group_id, type) WHERE deleted_at IS NULL`);
  await query(`CREATE INDEX IF NOT EXISTS idx_items_group_deleted ON items (group_id, deleted_at)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_items_name_lower ON items (group_id, lower(name))`);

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
      PRIMARY KEY (group_id, upload_id, chunk_index)
    )
  `);
  logger.info('Disk index schema ready');
}

export function ensureDiskIndexSchema(): Promise<void> {
  return ensureSchema('disk-index', migrate);
}
