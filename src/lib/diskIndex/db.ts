import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { DiskIndex, DiskIndexFileItem, DiskIndexFolderItem, DiskIndexItem } from './types';
import { getDataDir } from '@/lib/paths';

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
  const placeholders = ids.map(() => '?').join(', ');

  const transaction = database.transaction(() => {
    database.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${placeholders})`).run(groupId, ...ids);
    const rows = database.prepare('SELECT id, chunk_ids FROM items WHERE group_id = ? AND is_chunked = 1 AND deleted_at IS NULL').all(groupId) as Array<{ id: number; chunk_ids: string | null }>;
    for (const row of rows) {
      if (!row.chunk_ids) continue;
      const chunkIds = JSON.parse(row.chunk_ids) as number[];
      if (chunkIds.some(id => ids.includes(id))) {
        database.prepare('DELETE FROM items WHERE group_id = ? AND id = ?').run(groupId, row.id);
      }
    }
  });

  transaction();
}

export function softDeleteItems(groupId: string, ids: number[], deletedAt: number): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  const placeholders = ids.map(() => '?').join(', ');
  database.prepare(`UPDATE items SET deleted_at = ? WHERE group_id = ? AND id IN (${placeholders})`).run(deletedAt, groupId, ...ids);
}

export function restoreItemsDb(groupId: string, ids: number[]): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  const placeholders = ids.map(() => '?').join(', ');
  database.prepare(`UPDATE items SET deleted_at = NULL WHERE group_id = ? AND id IN (${placeholders})`).run(groupId, ...ids);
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

export function purgeItemsByIds(groupId: string, ids: number[]): void {
  if (ids.length === 0) return;
  const database = getDatabase();
  const placeholders = ids.map(() => '?').join(', ');
  database.prepare(`DELETE FROM items WHERE group_id = ? AND id IN (${placeholders})`).run(groupId, ...ids);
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
  const placeholders = ids.map(() => '?').join(', ');
  return database.prepare(
    `SELECT id, type, name, path FROM items WHERE group_id = ? AND id IN (${placeholders}) AND deleted_at IS NULL`
  ).all(groupId, ...ids) as Array<{ id: number; type: string; name: string; path: string }>;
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

  const fullyBackedUp = new Set<number>();
  const matchStmt = database.prepare(`
    SELECT DISTINCT s.id
    FROM items s
    JOIN items t ON t.group_id = ?
      AND t.type = 'file'
      AND t.deleted_at IS NULL
      AND (
        (t.source_group_id = ? AND t.source_message_id = s.id)
        OR (t.path = s.path AND t.name = s.name AND COALESCE(t.size,0) = COALESCE(s.size,0) AND COALESCE(t.mime_type,'') = COALESCE(s.mime_type,''))
      )
      AND COALESCE(t.name,'') = COALESCE(s.name,'')
      AND COALESCE(t.path,'') = COALESCE(s.path,'')
      AND COALESCE(t.description,'') = COALESCE(s.description,'')
      AND COALESCE(t.author,'') = COALESCE(s.author,'')
      AND COALESCE(t.year,'') = COALESCE(s.year,'')
      AND COALESCE(t.cover_url,'') = COALESCE(s.cover_url,'')
      AND COALESCE(t.category,'') = COALESCE(s.category,'')
      AND COALESCE(t.tags,'[]') = COALESCE(s.tags,'[]')
      AND COALESCE(t.is_broken,0) = COALESCE(s.is_broken,0)
    WHERE s.group_id = ? AND s.type = 'file' AND s.deleted_at IS NULL
  `);

  for (const targetGroupId of targetGroupIds) {
    const rows = matchStmt.all(targetGroupId, sourceGroupId, sourceGroupId) as { id: number }[];
    for (const row of rows) {
      fullyBackedUp.add(row.id);
    }
  }

  return [...sourceMap.entries()]
    .filter(([id]) => !fullyBackedUp.has(id))
    .map(([, item]) => item)
    .sort((a, b) => a.path.localeCompare(b.path) || a.date - b.date || a.id - b.id);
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
