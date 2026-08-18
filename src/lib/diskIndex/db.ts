import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { DiskIndex, DiskIndexFileItem, DiskIndexFolderItem, DiskIndexItem } from './types';
import { getDataDir } from '@/lib/paths';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES, type BookFacets } from '@/lib/books/types';

const DATA_DIR = getDataDir();
const DB_FILE = path.join(DATA_DIR, 'disk.db');

let db: Database.Database | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getDatabase(): Database.Database {
  if (db) return db;

  ensureDataDir();
  db = new Database(DB_FILE);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  // SQLite's own lower() only folds ASCII, so a search for "толстой" would miss
  // "Толстой". The library search runs through this instead, which keeps the
  // matching identical to the client-side matchesDiskIndexSearch it replaced.
  db.function('lower_u', { deterministic: true }, (value: unknown) => (
    typeof value === 'string' ? value.toLowerCase() : value as null
  ));
  initDb(db);
  runMigrations(db);
  return db;
}

// ---------------------------------------------------------------------------
// Migrations
// ---------------------------------------------------------------------------

/**
 * Each entry is applied exactly once, in order.
 * To add a new migration — append to this array; never edit existing entries.
 *
 * user_version is kept in sync: after all migrations run it equals
 * MIGRATIONS.length, so SQLite itself tracks the schema version.
 */
const MIGRATIONS: Array<{ description: string; up: string | ((database: Database.Database) => void) }> = [
  {
    description: 'initial schema',
    up: `
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY,
        group_id TEXT NOT NULL,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        size INTEGER,
        mime_type TEXT,
        date INTEGER,
        description TEXT,
        author TEXT,
        year TEXT,
        cover_url TEXT,
        category TEXT,
        is_chunked INTEGER DEFAULT 0,
        chunk_ids TEXT,
        source_group_id TEXT,
        source_message_id INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_items_group_path ON items(group_id, path);
      CREATE INDEX IF NOT EXISTS idx_items_group_id   ON items(group_id, id);
      CREATE INDEX IF NOT EXISTS idx_items_source_key ON items(group_id, source_group_id, source_message_id);

      CREATE TABLE IF NOT EXISTS disk_meta (
        group_id TEXT PRIMARY KEY,
        index_message_id INTEGER,
        updated_at INTEGER
      );
    `,
  },
  {
    description: 'add soft-delete column',
    up: `ALTER TABLE items ADD COLUMN deleted_at INTEGER DEFAULT NULL`,
  },
  {
    description: 'add favorites table',
    up: `
      CREATE TABLE IF NOT EXISTS favorites (
        group_id TEXT NOT NULL,
        item_id  INTEGER NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, item_id)
      );
    `,
  },
  {
    description: 'add file tags column',
    up: (database) => {
      ensureColumn(database, 'items', 'tags', 'TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_items_group_tags ON items(group_id, tags)');
    },
  },
  {
    description: 'add broken file flag',
    up: (database) => {
      ensureColumn(database, 'items', 'is_broken', 'INTEGER DEFAULT 0');
      database.exec('CREATE INDEX IF NOT EXISTS idx_items_group_broken ON items(group_id, is_broken)');
    },
  },
  {
    description: 'make favorites per-user',
    up: (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS favorites_temp (
          group_id TEXT NOT NULL,
          item_id  INTEGER NOT NULL,
          username TEXT NOT NULL,
          added_at INTEGER NOT NULL,
          PRIMARY KEY (group_id, item_id, username)
        );
      `);

      const tableExists = database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='favorites'").get();
      if (tableExists) {
        database.exec(`
          INSERT OR IGNORE INTO favorites_temp (group_id, item_id, username, added_at)
          SELECT group_id, item_id, 'admin', added_at FROM favorites;
        `);
        database.exec("DROP TABLE favorites;");
      }
      
      database.exec("ALTER TABLE favorites_temp RENAME TO favorites;");
    },
  },
  {
    description: 'add rebuild_chunks table',
    up: `
      CREATE TABLE IF NOT EXISTS rebuild_chunks (
        group_id TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        msg_id INTEGER NOT NULL,
        filename TEXT NOT NULL,
        path TEXT NOT NULL,
        size INTEGER NOT NULL,
        mime_type TEXT NOT NULL,
        date INTEGER NOT NULL,
        description TEXT,
        author TEXT,
        year TEXT,
        cover_url TEXT,
        category TEXT,
        tags TEXT,
        is_broken INTEGER NOT NULL,
        PRIMARY KEY (group_id, upload_id, chunk_index)
      );
    `,
  },
  {
    // `id` holds the Telegram message id, which is unique only *within a chat*.
    // As a bare PRIMARY KEY it was global, so `INSERT OR REPLACE` for one group
    // silently destroyed the row another group happened to hold under the same
    // id: copying a file into the backup group deleted a file from the source
    // index, and re-indexing the source deleted what the backup had copied.
    // The index kept losing rows and the same files were re-uploaded forever.
    //
    // The key has to be (group_id, id). SQLite cannot redefine a primary key in
    // place, so the table is rebuilt. Rows that already collided are long gone
    // and cannot be recovered here — re-index the affected group afterwards.
    description: 'scope item primary key to the group',
    up: (database) => {
      database.exec(`
        CREATE TABLE items_migrated (
          id INTEGER NOT NULL,
          group_id TEXT NOT NULL,
          type TEXT NOT NULL,
          name TEXT NOT NULL,
          path TEXT NOT NULL,
          size INTEGER,
          mime_type TEXT,
          date INTEGER,
          description TEXT,
          author TEXT,
          year TEXT,
          cover_url TEXT,
          category TEXT,
          is_chunked INTEGER DEFAULT 0,
          chunk_ids TEXT,
          source_group_id TEXT,
          source_message_id INTEGER,
          deleted_at INTEGER DEFAULT NULL,
          tags TEXT,
          is_broken INTEGER DEFAULT 0,
          PRIMARY KEY (group_id, id)
        );

        INSERT INTO items_migrated (
          id, group_id, type, name, path, size, mime_type, date,
          description, author, year, cover_url, category, is_chunked, chunk_ids,
          source_group_id, source_message_id, deleted_at, tags, is_broken
        )
        SELECT
          id, group_id, type, name, path, size, mime_type, date,
          description, author, year, cover_url, category, is_chunked, chunk_ids,
          source_group_id, source_message_id, deleted_at, tags, is_broken
        FROM items;

        DROP TABLE items;
        ALTER TABLE items_migrated RENAME TO items;

        CREATE INDEX IF NOT EXISTS idx_items_group_path   ON items(group_id, path);
        CREATE INDEX IF NOT EXISTS idx_items_group_id     ON items(group_id, id);
        CREATE INDEX IF NOT EXISTS idx_items_source_key   ON items(group_id, source_group_id, source_message_id);
        CREATE INDEX IF NOT EXISTS idx_items_group_tags   ON items(group_id, tags);
        CREATE INDEX IF NOT EXISTS idx_items_group_broken ON items(group_id, is_broken);

        -- Backup matching joins a target row to its source by
        -- (source_group_id, source_message_id). Without this index every
        -- candidate scans the whole source group.
        CREATE INDEX IF NOT EXISTS idx_items_backup_link  ON items(source_group_id, source_message_id);

        -- Covers the per-folder size/count rollups: the range scan runs over
        -- files only and reads size straight out of the index.
        CREATE INDEX IF NOT EXISTS idx_items_folder_stats ON items(group_id, type, path, size) WHERE deleted_at IS NULL;

      `);
    },
  },
  {
    // Backup matching pairs a target row with its source either by the backup
    // link or, for rows predating it, by identity. Without this index the
    // identity branch scans the whole target group once per source file, which
    // is what made picking backup candidates take minutes.
    description: 'index items by identity for backup matching',
    up: `CREATE INDEX IF NOT EXISTS idx_items_identity ON items(group_id, path, name) WHERE deleted_at IS NULL AND type = 'file'`,
  },
  {
    // The library lists a group's files ordered by name, which is not the same
    // order as idx_items_group_path (path first). Without this index the default
    // sort has to read and sort every file in the group — ~40k rows, ~170ms —
    // for each page of fifty. With it the first pages come straight off the
    // index in single-digit milliseconds.
    description: 'index files by name for library paging',
    up: `CREATE INDEX IF NOT EXISTS idx_items_group_type_name ON items(group_id, type, name COLLATE NOCASE, id) WHERE deleted_at IS NULL`,
  },
];

function initDb(_database: Database.Database): void {
  // Nothing to do here — all schema work is handled by runMigrations.
}

export function runMigrations(database: Database.Database): void {
  const currentVersion = (database.pragma('user_version', { simple: true }) as number) ?? 0;
  const pending = MIGRATIONS.slice(currentVersion);

  if (pending.length === 0) return;

  for (let i = 0; i < pending.length; i++) {
    const version = currentVersion + i + 1;
    const migration = pending[i];
    if (!migration) continue;

    database.transaction(() => {
      if (typeof migration.up === 'string') {
        database.exec(migration.up);
      } else {
        migration.up(database);
      }
      // user_version cannot be set via a bound parameter — interpolation is safe
      // here because `version` is always a plain integer derived from array length.
      database.pragma(`user_version = ${version}`);
    })();
  }
}

function ensureColumn(database: Database.Database, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (columns.some(c => c.name === column)) return;
  database.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/**
 * Close the live connection and clear the singleton so the next `getDb()` call
 * opens a fresh connection. Must be called before atomically replacing the DB
 * file on disk (e.g. during a restore from Telegram).
 */
export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

export function getDb(): Database.Database {
  return getDatabase();
}

export function checkpointDiskDb(): void {
  getDatabase().pragma('wal_checkpoint(TRUNCATE)');
}

export function getDiskDbPath(): string {
  return DB_FILE;
}

export function isDiskDbEmpty(): boolean {
  const database = getDatabase();
  const row = database.prepare('SELECT COUNT(*) AS count FROM items').get() as { count: number };
  return row.count === 0;
}

export function isGroupDbEmpty(groupId: string): boolean {
  const database = getDatabase();
  const row = database.prepare('SELECT COUNT(*) AS count FROM items WHERE group_id = ? AND deleted_at IS NULL').get(groupId) as { count: number };
  return row.count === 0;
}

export function upsertItems(groupId: string, items: DiskIndexItem[]): void {
  const database = getDatabase();
  const insert = database.prepare(`
    INSERT OR REPLACE INTO items (
      id, group_id, type, name, path, size, mime_type, date,
      description, author, year, cover_url, category, is_chunked, chunk_ids,
      source_group_id, source_message_id, tags, is_broken
    ) VALUES (
      @id, @groupId, @type, @name, @path, @size, @mimeType, @date,
      @description, @author, @year, @coverUrl, @category, @isChunked, @chunkIds,
      @source_group_id, @source_message_id, @tags, @isBroken
    )
  `);

  const transaction = database.transaction((rows: DiskIndexItem[]) => {
    for (const item of rows) {
      insert.run(serializeItem(groupId, item));
    }
  });

  transaction(items);
}

export function replaceGroupItems(groupId: string, items: DiskIndexItem[]): void {
  const database = getDatabase();
  const deleteStatement = database.prepare('DELETE FROM items WHERE group_id = ?');
  const insert = database.prepare(`
    INSERT OR REPLACE INTO items (
      id, group_id, type, name, path, size, mime_type, date,
      description, author, year, cover_url, category, is_chunked, chunk_ids,
      source_group_id, source_message_id, tags, is_broken
    ) VALUES (
      @id, @groupId, @type, @name, @path, @size, @mimeType, @date,
      @description, @author, @year, @coverUrl, @category, @isChunked, @chunkIds,
      @source_group_id, @source_message_id, @tags, @isBroken
    )
  `);

  const transaction = database.transaction((rows: DiskIndexItem[]) => {
    deleteStatement.run(groupId);
    for (const item of rows) {
      insert.run(serializeItem(groupId, item));
    }
  });

  transaction(items);
}

export function deleteItems(groupId: string, ids: number[]): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  const idSet = new Set(ids);

  const transaction = database.transaction(() => {
    inBatches(ids, batch => {
      const placeholders = batch.map(() => '?').join(', ');
      database.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${placeholders})`).run(groupId, ...batch);
    });
    const rows = database.prepare('SELECT id, chunk_ids FROM items WHERE group_id = ? AND is_chunked = 1 AND deleted_at IS NULL').all(groupId) as Array<{ id: number; chunk_ids: string | null }>;
    for (const row of rows) {
      if (!row.chunk_ids) continue;
      const chunkIds = JSON.parse(row.chunk_ids) as number[];
      // Set lookup rather than ids.includes(): this runs per chunked row, and
      // the id list can hold tens of thousands of entries.
      if (chunkIds.some(id => idSet.has(id))) {
        database.prepare('DELETE FROM items WHERE group_id = ? AND id = ?').run(groupId, row.id);
      }
    }
  });

  transaction();
}

export function softDeleteItems(groupId: string, ids: number[], deletedAt: number): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  database.transaction(() => {
    inBatches(ids, batch => {
      const placeholders = batch.map(() => '?').join(', ');
      database.prepare(`UPDATE items SET deleted_at = ? WHERE group_id = ? AND id IN (${placeholders})`).run(deletedAt, groupId, ...batch);
    });
  })();
}

export function restoreItemsDb(groupId: string, ids: number[]): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  database.transaction(() => {
    inBatches(ids, batch => {
      const placeholders = batch.map(() => '?').join(', ');
      database.prepare(`UPDATE items SET deleted_at = NULL WHERE group_id = ? AND id IN (${placeholders})`).run(groupId, ...batch);
    });
  })();
}

export function getTrashedItems(groupId: string): Array<any> {
  const database = getDatabase();
  return database.prepare('SELECT * FROM items WHERE group_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC').all(groupId);
}

export function purgeExpiredItems(groupId: string): number[] {
  const database = getDatabase();
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const rows = database.prepare('SELECT id FROM items WHERE group_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?').all(groupId, cutoff) as Array<{ id: number }>;
  const ids = rows.map(r => r.id);
  if (ids.length > 0) {
    const placeholders = ids.map(() => '?').join(', ');
    database.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${placeholders})`).run(groupId, ...ids);
  }
  return ids;
}

// SQLite caps the number of bound parameters per statement (32766 by default),
// so an `IN (...)` built from a caller-supplied id list is only safe while that
// list stays small. Bulk operations — emptying a large trash, de-duplicating a
// backup group — blow straight past it with "too many SQL variables", after the
// caller has already done the irreversible half of the work. Every id list is
// therefore spent in slices.
const SQL_PARAM_BATCH = 500;

function inBatches<T>(items: T[], run: (batch: T[]) => void): void {
  for (let i = 0; i < items.length; i += SQL_PARAM_BATCH) {
    run(items.slice(i, i + SQL_PARAM_BATCH));
  }
}

export function purgeItemsByIds(groupId: string, ids: number[]): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  database.transaction(() => {
    inBatches(ids, batch => {
      const placeholders = batch.map(() => '?').join(', ');
      database.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${placeholders})`).run(groupId, ...batch);
    });
  })();
}

export function getLiveChildCount(groupId: string, folderPath: string): number {
  const database = getDatabase();
  const like = folderPath.endsWith('/') ? `${folderPath}%` : `${folderPath}/%`;
  const row = database.prepare(
    `SELECT COUNT(*) AS count FROM items WHERE group_id = ? AND deleted_at IS NULL AND (path = ? OR path LIKE ?)`
  ).get(groupId, folderPath, like) as { count: number };
  return row.count;
}

export function getItemsByIds(groupId: string, ids: number[]): Array<{ id: number; type: string; name: string; path: string }> {
  if (ids.length === 0) return [];
  const database = getDatabase();
  const out: Array<{ id: number; type: string; name: string; path: string }> = [];
  inBatches(ids, batch => {
    const placeholders = batch.map(() => '?').join(', ');
    out.push(...database.prepare(
      `SELECT id, type, name, path FROM items WHERE group_id = ? AND id IN (${placeholders}) AND deleted_at IS NULL`
    ).all(groupId, ...batch) as Array<{ id: number; type: string; name: string; path: string }>);
  });
  return out;
}

export function getLiveChildIds(groupId: string, folderPath: string): number[] {
  const database = getDatabase();
  const like = folderPath.endsWith('/') ? `${folderPath}%` : `${folderPath}/%`;
  const rows = database.prepare(
    `SELECT id FROM items WHERE group_id = ? AND deleted_at IS NULL AND (path = ? OR path LIKE ?)`
  ).all(groupId, folderPath, like) as Array<{ id: number }>;
  return rows.map(r => r.id);
}

export function renameItem(groupId: string, id: number, newName: string): void {
  const database = getDatabase();
  database.prepare('UPDATE items SET name = ? WHERE group_id = ? AND id = ?').run(newName, groupId, id);
}

export function moveItems(groupId: string, ids: number[], newPath: string, newFilename: string): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  const transaction = database.transaction(() => {
    for (const id of ids) {
      database.prepare('UPDATE items SET path = ?, name = ? WHERE group_id = ? AND id = ?').run(newPath, newFilename, groupId, id);
    }
  });
  transaction();
}

export function updateFileMetadata(groupId: string, ids: number[], fields: Record<string, any>): void {
  if (ids.length === 0) return;

  const columnMap: Record<string, string> = {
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

  const assignments: string[] = [];
  const values: any[] = [];
  for (const [key, column] of Object.entries(columnMap)) {
    if (!(key in fields)) continue;
    assignments.push(`${column} = ?`);
    values.push(key === 'tags' ? JSON.stringify(fields[key] ?? []) : key === 'isBroken' ? (fields[key] ? 1 : 0) : fields[key]);
  }

  if (assignments.length === 0) return;

  const database = getDatabase();
  const placeholders = ids.map(() => '?').join(', ');
  database.prepare(`
    UPDATE items
    SET ${assignments.join(', ')}
    WHERE group_id = ? AND type = 'file' AND deleted_at IS NULL AND (
      id IN (${placeholders})
      OR EXISTS (
        SELECT 1 FROM json_each(COALESCE(items.chunk_ids, '[]'))
        WHERE CAST(json_each.value AS INTEGER) IN (${placeholders})
      )
    )
  `).run(...values, groupId, ...ids, ...ids);
}

export function addFolderRecord(groupId: string, item: DiskIndexFolderItem): void {
  upsertItems(groupId, [item]);
}

export function setDiskMeta(groupId: string, indexMessageId: number): void {
  const database = getDatabase();
  database.prepare(`
    INSERT OR REPLACE INTO disk_meta (group_id, index_message_id, updated_at)
    VALUES (?, ?, ?)
  `).run(groupId, indexMessageId, Date.now());
}

export function addFavorite(groupId: string, itemId: number, username = 'admin'): void {
  const database = getDatabase();
  database.prepare(`INSERT OR IGNORE INTO favorites (group_id, item_id, username, added_at) VALUES (?, ?, ?, ?)`).run(groupId, itemId, username, Date.now());
}

export function removeFavorite(groupId: string, itemId: number, username = 'admin'): void {
  const database = getDatabase();
  database.prepare(`DELETE FROM favorites WHERE group_id = ? AND item_id = ? AND username = ?`).run(groupId, itemId, username);
}

export function getFavoriteIds(groupId: string, username = 'admin'): number[] {
  const database = getDatabase();
  const rows = database.prepare(`SELECT item_id FROM favorites WHERE group_id = ? AND username = ? ORDER BY added_at DESC`).all(groupId, username) as Array<{ item_id: number }>;
  return rows.map(r => r.item_id);
}

export function getFavoriteItems(groupId: string, username = 'admin'): Array<any> {
  const database = getDatabase();
  return database.prepare(`
    SELECT i.* FROM items i
    INNER JOIN favorites f ON f.group_id = i.group_id AND f.item_id = i.id
    WHERE i.group_id = ? AND i.deleted_at IS NULL AND f.username = ?
    ORDER BY f.added_at DESC
  `).all(groupId, username);
}

export function getDiskMeta(groupId: string): { indexMessageId: number } | null {
  const database = getDatabase();
  const row = database.prepare('SELECT index_message_id FROM disk_meta WHERE group_id = ?').get(groupId) as { index_message_id: number } | undefined;
  return row ? { indexMessageId: row.index_message_id } : null;
}

export function countLiveFiles(groupId: string): number {
  const database = getDatabase();
  const row = database.prepare(`
    SELECT COUNT(*) AS count
    FROM items
    WHERE group_id = ? AND type = 'file' AND deleted_at IS NULL
  `).get(groupId) as { count: number };
  return row.count;
}

// ---------------------------------------------------------------------------
// Browsing
//
// The drive and the library used to be served by building the *entire* index
// for a group into memory on every request and walking it in JS. At forty
// thousand files that is tens of megabytes of objects per request, plus a
// folder-stats pass that compares every file against every folder. Reading one
// page of one folder straight out of SQLite keeps the first batch instant no
// matter how large the group grows.
// ---------------------------------------------------------------------------

/** Totals for a whole group, aggregated by SQLite rather than in JS. */
export function getGroupTotals(groupId: string): { totalCount: number; totalFileCount: number; totalSize: number } {
  const row = getDatabase().prepare(`
    SELECT
      COUNT(*) AS totalCount,
      COALESCE(SUM(type = 'file'), 0) AS totalFileCount,
      COALESCE(SUM(CASE WHEN type = 'file' THEN COALESCE(size, 0) ELSE 0 END), 0) AS totalSize
    FROM items
    WHERE group_id = ? AND deleted_at IS NULL
  `).get(groupId) as { totalCount: number; totalFileCount: number; totalSize: number };
  return row;
}

/** Number of direct children of `path`, for the caller's paging maths. */
export function countFolderItems(groupId: string, path: string): number {
  const row = getDatabase().prepare(`
    SELECT COUNT(*) AS count FROM items
    WHERE group_id = ? AND deleted_at IS NULL AND path = ?
  `).get(groupId, path) as { count: number };
  return row.count;
}

/**
 * One page of a folder's direct children, folders first then files, each block
 * by name. The ordering is stable so paging cannot skip or repeat an item.
 */
export function listFolderItems(
  groupId: string,
  path: string,
  options: { limit?: number; offset?: number } = {},
): DiskIndexItem[] {
  const { limit, offset = 0 } = options;
  const rows = getDatabase().prepare(`
    SELECT * FROM items
    WHERE group_id = @groupId AND deleted_at IS NULL AND path = @path
    ORDER BY (type = 'folder') DESC, name COLLATE NOCASE ASC, id ASC
    LIMIT @limit OFFSET @offset
  `).all({ groupId, path, limit: limit ?? -1, offset }) as any[];
  return rows.map(deserializeRow);
}

/**
 * File count and byte total for the given folders, counting everything nested
 * beneath each one.
 *
 * The two halves of the UNION are deliberate. Expressed as a single
 * `path = @f OR (path >= ... AND path < ...)` SQLite gives up on the index and
 * scans every file in the group — for a folder holding forty thousand files
 * that is seconds. As two branches both run as index range scans.
 *
 * The children bound is `[@f || '/', @f || '0')`: '/' is 0x2F and '0' is 0x30,
 * so the range holds exactly the paths starting with `@f || '/'`. Widening it
 * to start at `@f` would be wrong — a sibling like `/Book/Бизнес и деньги`
 * sorts inside `['/Book/Бизнес', '/Book/Бизнес0')` and would be counted as a
 * child of `/Book/Бизнес`.
 */
export function getFolderStats(groupId: string, folderPaths: string[]): Map<string, { fileCount: number; folderSize: number }> {
  const stats = new Map<string, { fileCount: number; folderSize: number }>();
  if (folderPaths.length === 0) return stats;

  const stmt = getDatabase().prepare(`
    SELECT COALESCE(SUM(fileCount), 0) AS fileCount, COALESCE(SUM(folderSize), 0) AS folderSize
    FROM (
      SELECT COUNT(*) AS fileCount, COALESCE(SUM(COALESCE(size, 0)), 0) AS folderSize
      FROM items
      WHERE group_id = @groupId AND type = 'file' AND deleted_at IS NULL
        AND path = @folderPath
      UNION ALL
      SELECT COUNT(*), COALESCE(SUM(COALESCE(size, 0)), 0)
      FROM items
      WHERE group_id = @groupId AND type = 'file' AND deleted_at IS NULL
        AND path >= @folderPath || '/' AND path < @folderPath || '0'
    )
  `);

  for (const folderPath of folderPaths) {
    stats.set(folderPath, stmt.get({ groupId, folderPath }) as { fileCount: number; folderSize: number });
  }
  return stats;
}

/** How many live files a group holds. */
export function countGroupFiles(groupId: string): number {
  const row = getDatabase().prepare(`
    SELECT COUNT(*) AS count FROM items
    WHERE group_id = ? AND type = 'file' AND deleted_at IS NULL
  `).get(groupId) as { count: number };
  return row.count;
}

/**
 * One page of a group's files, in a stable order so paging cannot skip or
 * repeat a row while the caller walks through it.
 */
export function listGroupFiles(
  groupId: string,
  options: { limit?: number; offset?: number } = {},
): DiskIndexFileItem[] {
  const { limit, offset = 0 } = options;
  const rows = getDatabase().prepare(`
    SELECT * FROM items
    WHERE group_id = @groupId AND type = 'file' AND deleted_at IS NULL
    ORDER BY path COLLATE NOCASE ASC, name COLLATE NOCASE ASC, id ASC
    LIMIT @limit OFFSET @offset
  `).all({ groupId, limit: limit ?? -1, offset }) as any[];
  return rows.map(deserializeRow).filter((item): item is DiskIndexFileItem => item.type === 'file');
}

// ---------------------------------------------------------------------------
// Library
//
// The books page used to pull every row of the group into the browser — ~16 MB
// of JSON for forty thousand files, in forty sequential requests — and filter,
// sort and page it there. These queries do that work in SQLite, so painting the
// library costs one query for the fifty rows actually on screen plus two
// aggregates for the counters, whatever the library's size.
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
 * Identifies a book row the way the library used to in the browser: by mime
 * type, falling back to the filename extension. Both lists are our own
 * constants, but they are checked before interpolation so that editing one
 * cannot turn it into SQL.
 */
const BOOK_FILTER_SQL = (() => {
  const mimes = BOOK_MIME_TYPES.filter(mime => /^[a-z0-9.+/-]+$/i.test(mime));
  const extensions = BOOK_EXTENSIONS.filter(ext => /^[a-z0-9]+$/i.test(ext));
  const byMime = `mime_type IN (${mimes.map(mime => `'${mime}'`).join(', ')})`;
  // LIKE is ASCII-case-insensitive, so this catches '.PDF' as well as '.pdf'.
  const byExtension = extensions.map(ext => `name LIKE '%.${ext}'`).join(' OR ');
  return `(${byMime} OR ${byExtension})`;
})();

const BOOK_CATEGORY_SQL = `COALESCE(NULLIF(category, ''), 'uncategorized')`;

const BOOK_SEARCH_COLUMNS = ['name', 'author', 'description', 'year', 'tags'];

const BOOK_SORT_SQL: Record<BookSortField, (direction: 'ASC' | 'DESC') => string> = {
  title:  direction => `name COLLATE NOCASE ${direction}, id ASC`,
  author: direction => `COALESCE(author, '') COLLATE NOCASE ${direction}, name COLLATE NOCASE ASC, id ASC`,
  year:   direction => `CAST(COALESCE(NULLIF(year, ''), '0') AS INTEGER) ${direction}, name COLLATE NOCASE ASC, id ASC`,
  date:   direction => `COALESCE(date, 0) ${direction}, id ${direction}`,
  size:   direction => `COALESCE(size, 0) ${direction}, name COLLATE NOCASE ASC, id ASC`,
};

function bookWhere(query: BookQuery): { sql: string; params: Record<string, unknown> } {
  const params: Record<string, unknown> = {};
  let sql = `group_id = @groupId AND type = 'file' AND deleted_at IS NULL AND ${BOOK_FILTER_SQL}`;

  if (query.category && query.category !== 'all') {
    sql += ` AND ${BOOK_CATEGORY_SQL} = @category`;
    params['category'] = query.category;
  }

  const search = query.search?.trim().toLowerCase();
  if (search) {
    // Already lowercased here, so lower_u only has to run on the column side.
    const clauses = BOOK_SEARCH_COLUMNS.map(column => `instr(lower_u(COALESCE(${column}, '')), @search) > 0`);
    sql += ` AND (${clauses.join(' OR ')})`;
    params['search'] = search;
  }

  return { sql, params };
}

function bookOrderBy(query: BookQuery): string {
  const direction = query.sortOrder === 'desc' ? 'DESC' : 'ASC';
  const field: BookSortField = query.sortBy && query.sortBy in BOOK_SORT_SQL ? query.sortBy : 'title';
  return BOOK_SORT_SQL[field](direction);
}

/** One page of the group's books — filtered, sorted and sliced by SQLite. */
export function listBooks(groupId: string, query: BookQuery = {}): DiskIndexFileItem[] {
  const { sql, params } = bookWhere(query);
  const rows = getDatabase().prepare(`
    SELECT * FROM items
    WHERE ${sql}
    ORDER BY ${bookOrderBy(query)}
    LIMIT @limit OFFSET @offset
  `).all({
    ...params,
    groupId,
    limit: query.limit && query.limit > 0 ? query.limit : -1,
    offset: query.offset ?? 0,
  }) as any[];
  return rows.map(deserializeRow).filter((item): item is DiskIndexFileItem => item.type === 'file');
}

/** How many books match `query`, ignoring its paging. */
export function countBooks(groupId: string, query: BookQuery = {}): number {
  const { sql, params } = bookWhere(query);
  const row = getDatabase().prepare(`
    SELECT COUNT(*) AS count FROM items WHERE ${sql}
  `).get({ ...params, groupId }) as { count: number };
  return row.count;
}

/**
 * Counters for the category sidebar and the header line. Deliberately over the
 * whole library rather than the current query — that is what the counts meant
 * when they were computed from the full client-side list.
 */
export function getBookFacets(groupId: string): BookFacets {
  const { sql } = bookWhere({});
  const database = getDatabase();

  const totals = database.prepare(`
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(COALESCE(size, 0)), 0) AS totalSize,
      COUNT(DISTINCT NULLIF(author, '')) AS authorCount
    FROM items WHERE ${sql}
  `).get({ groupId }) as { total: number; totalSize: number; authorCount: number };

  const rows = database.prepare(`
    SELECT ${BOOK_CATEGORY_SQL} AS category, COUNT(*) AS count
    FROM items WHERE ${sql}
    GROUP BY category
  `).all({ groupId }) as Array<{ category: string; count: number }>;

  const categories: Record<string, number> = {};
  for (const row of rows) categories[row.category] = row.count;

  return { ...totals, categories };
}

/** Every live item in a group. Only for callers that genuinely need them all. */
export function listGroupItems(groupId: string): DiskIndexItem[] {
  const rows = getDatabase().prepare(`
    SELECT * FROM items
    WHERE group_id = ? AND deleted_at IS NULL
    ORDER BY (type = 'folder') DESC, name COLLATE NOCASE ASC, id ASC
  `).all(groupId) as any[];
  return rows.map(deserializeRow);
}

/** Every folder path in a group, including the root. */
export function listAllPaths(groupId: string): string[] {
  const rows = getDatabase().prepare(`
    SELECT DISTINCT CASE WHEN path = '/' THEN '/' || name ELSE path || '/' || name END AS full_path
    FROM items
    WHERE group_id = ? AND deleted_at IS NULL AND type = 'folder'
  `).all(groupId) as { full_path: string }[];
  return ['/', ...rows.map(row => row.full_path)];
}

export function getBackupCandidateItems(sourceGroupId: string, targetGroupIds: string[]): DiskIndexFileItem[] {
  if (targetGroupIds.length === 0) return [];

  const database = getDatabase();

  const allSource = database.prepare(`
    SELECT * FROM items
    WHERE group_id = ? AND type = 'file' AND deleted_at IS NULL
  `).all(sourceGroupId) as any[];

  const sourceMap = new Map<number, DiskIndexFileItem>();
  for (const row of allSource) {
    const item = deserializeRow(row);
    if (item.type === 'file') sourceMap.set(item.id, item);
  }

  if (sourceMap.size === 0) return [];

  const presentInTarget = new Set<number>();

  for (const targetGroupId of targetGroupIds) {
    const rows = getPresentSourceIds(database, sourceGroupId, targetGroupId);
    for (const row of rows) {
      presentInTarget.add(row.id);
    }
  }

  // Only the *file* has to be copied. Metadata drift used to disqualify a match
  // here, which meant a file whose description or tags had changed after the
  // copy was treated as missing and uploaded to Telegram all over again — every
  // single run, forever, since a caption older than 48h can no longer be
  // edited. Drift is handled by getBackupMetadataDriftItems() instead, which
  // never re-uploads the file itself.
  return [...sourceMap.entries()]
    .filter(([id]) => !presentInTarget.has(id))
    .map(([, item]) => item)
    .sort((a, b) => a.path.localeCompare(b.path) || a.date - b.date || a.id - b.id);
}

/**
 * Source ids whose file already sits in `targetGroupId` — matched by the backup
 * link the copier writes, or, for rows predating it, by identity (same path,
 * name, size and type). Deliberately says nothing about metadata.
 */
function getPresentSourceIds(
  database: Database.Database,
  sourceGroupId: string,
  targetGroupId: string,
): { id: number }[] {
  // Written as two EXISTS subqueries rather than a join with an OR. The OR
  // form left SQLite unable to use either index, so matching forty thousand
  // source files against the target took minutes; this way each branch is an
  // index lookup and the whole thing runs in well under a second.
  return database.prepare(`
    SELECT s.id
    FROM items s
    WHERE s.group_id = @sourceGroupId AND s.type = 'file' AND s.deleted_at IS NULL
      AND (
        EXISTS (
          SELECT 1 FROM items t
          WHERE t.group_id = @targetGroupId AND t.type = 'file' AND t.deleted_at IS NULL
            AND t.source_group_id = @sourceGroupId AND t.source_message_id = s.id
        )
        OR EXISTS (
          SELECT 1 FROM items t
          WHERE t.group_id = @targetGroupId AND t.type = 'file' AND t.deleted_at IS NULL
            AND t.path = s.path AND t.name = s.name
            AND COALESCE(t.size, 0) = COALESCE(s.size, 0)
            AND COALESCE(t.mime_type, '') = COALESCE(s.mime_type, '')
        )
      )
  `).all({ sourceGroupId, targetGroupId }) as { id: number }[];
}

/** One source file whose copy exists but carries stale metadata. */
export interface BackupMetadataDrift {
  targetGroupId: string;
  source: DiskIndexFileItem;
  target: DiskIndexFileItem;
}

/**
 * Files already present in a target whose descriptive fields have since drifted
 * apart from the source. These need a metadata sync, never a re-upload — the
 * bytes in Telegram are already correct.
 */
export function getBackupMetadataDriftItems(
  sourceGroupId: string,
  targetGroupIds: string[],
): BackupMetadataDrift[] {
  if (targetGroupIds.length === 0) return [];

  const database = getDatabase();
  const drift: BackupMetadataDrift[] = [];

  // Same reason as getPresentSourceIds: each matching rule gets its own
  // indexed branch instead of an OR that defeats both indexes. The identity
  // branch cannot report a name or path drift — matching on those two fields
  // and then requiring them to differ is a contradiction — so a renamed copy
  // is only ever found through the backup link, which is exactly right.
  const driftPredicate = `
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

  // Run as two statements and merge here rather than as one UNION: joined by
  // UNION, SQLite re-plans and one branch loses its index, turning a fifth of
  // a second into minutes.
  const byLinkStmt = database.prepare(`
    SELECT s.id AS source_id, t.id AS target_id
    FROM items s
    JOIN items t ON t.group_id = @targetGroupId AND t.type = 'file' AND t.deleted_at IS NULL
      AND t.source_group_id = @sourceGroupId AND t.source_message_id = s.id
    WHERE s.group_id = @sourceGroupId AND s.type = 'file' AND s.deleted_at IS NULL
      AND (${driftPredicate})
  `);

  const byIdentityStmt = database.prepare(`
    SELECT s.id AS source_id, t.id AS target_id
    FROM items s
    JOIN items t ON t.group_id = @targetGroupId AND t.type = 'file' AND t.deleted_at IS NULL
      AND t.path = s.path AND t.name = s.name
      AND COALESCE(t.size, 0) = COALESCE(s.size, 0)
      AND COALESCE(t.mime_type, '') = COALESCE(s.mime_type, '')
    WHERE s.group_id = @sourceGroupId AND s.type = 'file' AND s.deleted_at IS NULL
      AND (${driftPredicate})
  `);

  const selectById = database.prepare(`SELECT * FROM items WHERE group_id = ? AND id = ?`);

  for (const targetGroupId of targetGroupIds) {
    const params = { sourceGroupId, targetGroupId };
    const pairs = [
      ...byLinkStmt.all(params) as { source_id: number; target_id: number }[],
      ...byIdentityStmt.all(params) as { source_id: number; target_id: number }[],
    ];

    const seen = new Set<string>();
    for (const pair of pairs) {
      const key = `${pair.source_id} ${pair.target_id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const source = deserializeRow(selectById.get(sourceGroupId, pair.source_id));
      const target = deserializeRow(selectById.get(targetGroupId, pair.target_id));
      if (source.type !== 'file' || target.type !== 'file') continue;
      drift.push({ targetGroupId, source, target });
    }
  }

  return drift;
}

export function findBackupTargetItem(
  sourceGroupId: string,
  targetGroupId: string,
  source: Pick<DiskIndexFileItem, 'id' | 'filename' | 'path' | 'size' | 'mimeType'>,
): DiskIndexFileItem | null {
  const database = getDatabase();
  const row = database.prepare(`
    SELECT *
    FROM items
    WHERE group_id = @targetGroupId
      AND type = 'file'
      AND deleted_at IS NULL
      AND (
        (source_group_id = @sourceGroupId AND source_message_id = @sourceMessageId)
        OR (
          path = @path
          AND name = @filename
          AND COALESCE(size, 0) = @size
          AND COALESCE(mime_type, '') = @mimeType
        )
      )
    ORDER BY CASE
      WHEN source_group_id = @sourceGroupId AND source_message_id = @sourceMessageId THEN 0
      ELSE 1
    END
    LIMIT 1
  `).get({
    sourceGroupId,
    targetGroupId,
    sourceMessageId: source.id,
    path: source.path,
    filename: source.filename,
    size: source.size ?? 0,
    mimeType: source.mimeType ?? '',
  }) as any;

  if (!row) return null;
  const item = deserializeRow(row);
  return item.type === 'file' ? item : null;
}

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

function migrateSourceIdentityColumns(database: Database.Database): void {
  ensureColumn(database, 'items', 'source_group_id', 'TEXT');
  ensureColumn(database, 'items', 'source_message_id', 'INTEGER');
  ensureColumn(database, 'items', 'tags', 'TEXT');
  ensureColumn(database, 'items', 'is_broken', 'INTEGER DEFAULT 0');
  database.exec('CREATE INDEX IF NOT EXISTS idx_items_group_tags ON items(group_id, tags)');
  database.exec('CREATE INDEX IF NOT EXISTS idx_items_group_broken ON items(group_id, is_broken)');
}

function ensureSourceIdentityColumns(database: Database.Database): void {
  migrateSourceIdentityColumns(database);
}

export function getItemById(groupId: string, id: number): DiskIndexItem | null {
  const database = getDatabase();
  const row = database.prepare(
    'SELECT * FROM items WHERE group_id = ? AND id = ? AND deleted_at IS NULL'
  ).get(groupId, id) as any;
  return row ? deserializeRow(row) : null;
}

export function getFileByAnyId(groupId: string, id: number): DiskIndexItem | null {
  const database = getDatabase();
  const row = database.prepare(`
    SELECT * FROM items
    WHERE group_id = ? AND deleted_at IS NULL AND (
      id = ?
      OR EXISTS (
        SELECT 1 FROM json_each(COALESCE(chunk_ids, '[]'))
        WHERE CAST(json_each.value AS INTEGER) = ?
      )
    )
    LIMIT 1
  `).get(groupId, id, id) as any;
  return row ? deserializeRow(row) : null;
}

export function insertRebuildChunk(groupId: string, chunk: {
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
}): void {
  const database = getDatabase();
  database.prepare(`
    INSERT OR REPLACE INTO rebuild_chunks (
      group_id, upload_id, chunk_index, msg_id, filename, path, size, mime_type, date,
      description, author, year, cover_url, category, tags, is_broken
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?
    )
  `).run(
    groupId,
    chunk.uploadId,
    chunk.chunkIndex,
    chunk.msgId,
    chunk.filename,
    chunk.path,
    chunk.size,
    chunk.mimeType,
    chunk.date,
    chunk.description ?? null,
    chunk.author ?? null,
    chunk.year ?? null,
    chunk.coverUrl ?? null,
    chunk.category ?? null,
    chunk.tags ? JSON.stringify(chunk.tags) : null,
    chunk.isBroken ? 1 : 0
  );
}

export function processRebuildChunks(groupId: string): void {
  const database = getDatabase();
  
  // Get all unique upload_ids for this group
  const uploadIds = database.prepare('SELECT DISTINCT upload_id FROM rebuild_chunks WHERE group_id = ?').all(groupId) as Array<{ upload_id: string }>;
  
  const selectChunks = database.prepare('SELECT * FROM rebuild_chunks WHERE group_id = ? AND upload_id = ? ORDER BY chunk_index ASC');
  const insertItem = database.prepare(`
    INSERT OR REPLACE INTO items (
      id, group_id, type, name, path, size, mime_type, date,
      description, author, year, cover_url, category, is_chunked, chunk_ids,
      source_group_id, source_message_id, tags, is_broken
    ) VALUES (
      ?, ?, 'file', ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, 1, ?,
      NULL, NULL, ?, ?
    )
  `);

  database.transaction(() => {
    for (const { upload_id } of uploadIds) {
      const chunks = selectChunks.all(groupId, upload_id) as any[];
      if (chunks.length === 0) continue;
      
      const firstChunk = chunks[0];
      const chunkIds = chunks.map(c => c.msg_id);
      
      insertItem.run(
        firstChunk.msg_id,
        groupId,
        firstChunk.filename,
        firstChunk.path,
        firstChunk.size,
        firstChunk.mime_type,
        firstChunk.date,
        firstChunk.description,
        firstChunk.author,
        firstChunk.year,
        firstChunk.cover_url,
        firstChunk.category,
        JSON.stringify(chunkIds),
        firstChunk.tags,
        firstChunk.is_broken
      );
    }
    
    // Clear rebuild_chunks
    database.prepare('DELETE FROM rebuild_chunks WHERE group_id = ?').run(groupId);
  })();
}

ensureSourceIdentityColumns(getDatabase());
