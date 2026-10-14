import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { AppSettings } from '../settings/storage';
import type { GroupsConfig } from '../groups/types';
import type { ShareToken } from '../shareTokens/storage';
import type { ChunkSession } from '../upload/chunkSessions';
import type { QueueItem } from '../upload/uploadQueue';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();
const DB_FILE = path.join(DATA_DIR, 'app-state.db');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const GROUPS_FILE = path.join(DATA_DIR, 'groups.json');
const SHARE_TOKENS_FILE = path.join(DATA_DIR, 'share-tokens.json');
const CHUNK_SESSIONS_FILE = path.join(DATA_DIR, 'chunk-sessions.json');
const UPLOAD_QUEUE_FILE = path.join(DATA_DIR, 'upload-queue.json');

const SETTINGS_MIGRATION = 'settings-json-import-v1';
const GROUPS_MIGRATION = 'groups-json-import-v1';
const SHARE_TOKENS_MIGRATION = 'share-tokens-json-import-v1';
const CHUNK_SESSIONS_MIGRATION = 'chunk-sessions-json-import-v1';
const UPLOAD_QUEUE_MIGRATION = 'upload-queue-json-import-v1';
const QUEUE_RECOVERY_MIGRATION = 'upload-queue-startup-recovery-v1';

let db: Database.Database | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function addColumnIfMissing(database: Database.Database, tableName: string, columnName: string, columnDefinition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (columns.some(column => column.name === columnName)) return;
  database.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`);
}

function initDb(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      allowed_paths TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS share_tokens (
      token TEXT PRIMARY KEY,
      target_type TEXT NOT NULL DEFAULT 'folder',
      folder_path TEXT NOT NULL,
      file_id INTEGER,
      group_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_share_tokens_expires_at ON share_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS chunk_sessions (
      upload_id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      original_size INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      chunk_size INTEGER,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chunk_session_messages (
      upload_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      PRIMARY KEY (upload_id, chunk_index),
      FOREIGN KEY (upload_id) REFERENCES chunk_sessions(upload_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS upload_queue (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      path TEXT NOT NULL,
      size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      chunk_index INTEGER,
      total_chunks INTEGER,
      upload_id TEXT,
      batch_id TEXT,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      completed_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_upload_queue_status_priority_created_at
      ON upload_queue(status, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_upload_queue_batch_id ON upload_queue(batch_id);
    CREATE INDEX IF NOT EXISTS idx_upload_queue_status_completed_at ON upload_queue(status, completed_at);
    CREATE INDEX IF NOT EXISTS idx_upload_queue_upload_id ON upload_queue(upload_id);

    CREATE TABLE IF NOT EXISTS worker_leases (
      name TEXT PRIMARY KEY,
      holder_id TEXT NOT NULL,
      acquired_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backup_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL,
      source_group_id TEXT NOT NULL,
      target_group_ids TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      total INTEGER NOT NULL DEFAULT 0,
      copied INTEGER NOT NULL DEFAULT 0,
      skipped INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      last_processed_index INTEGER NOT NULL DEFAULT 0,
      current_file TEXT NOT NULL DEFAULT '',
      next_allowed_at INTEGER,
      errors TEXT NOT NULL DEFAULT '[]',
      skipped_files TEXT NOT NULL DEFAULT '[]',
      failed_files TEXT NOT NULL DEFAULT '[]',
      targets TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS telegram_sessions (
      id TEXT PRIMARY KEY,
      session_string TEXT NOT NULL,
      phone_number TEXT,
      username TEXT,
      first_name TEXT,
      last_name TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      flooded_until INTEGER DEFAULT 0,
      paused_until INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  addColumnIfMissing(database, 'share_tokens', 'target_type', "TEXT NOT NULL DEFAULT 'folder'");
  addColumnIfMissing(database, 'share_tokens', 'file_id', 'INTEGER');
  addColumnIfMissing(database, 'chunk_sessions', 'chunk_size', 'INTEGER');
  // Which version of the file the session is for — see ChunkSession.fingerprint.
  addColumnIfMissing(database, 'chunk_sessions', 'fingerprint', 'TEXT');
  addColumnIfMissing(database, 'app_users', 'can_share', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(database, 'app_users', 'restrict_files', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(database, 'app_users', 'restrict_folders', 'INTEGER NOT NULL DEFAULT 0');
  // Blank means "not configured" and resolves to DEFAULT_USER_SECTIONS, so
  // existing rows do not need backfilling.
  addColumnIfMissing(database, 'app_users', 'allowed_sections', "TEXT NOT NULL DEFAULT ''");
  // Same convention: blank is "not configured" and resolves to the active disk
  // alone, which is what every existing account could already reach.
  addColumnIfMissing(database, 'app_users', 'allowed_groups', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, 'share_tokens', 'created_by', "TEXT NOT NULL DEFAULT 'admin'");
  // Which run owns the backup row — see claimBackupSlot. NULL on a row written
  // before it existed; such a row is never running at boot, so any start or
  // resume replaces it before a runner reads it.
  addColumnIfMissing(database, 'backup_state', 'run_id', 'TEXT');
}

function hasMigration(database: Database.Database, name: string): boolean {
  const row = database.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(name);
  return Boolean(row);
}

function markMigration(database: Database.Database, name: string): void {
  database.prepare(`
    INSERT OR REPLACE INTO schema_migrations (name, applied_at)
    VALUES (?, ?)
  `).run(name, Date.now());
}

function importSettings(database: Database.Database): void {
  if (hasMigration(database, SETTINGS_MIGRATION)) return;
  const row = database.prepare('SELECT COUNT(*) AS count FROM app_settings').get() as { count: number };
  if (row.count > 0) {
    markMigration(database, SETTINGS_MIGRATION);
    return;
  }

  const settings = readJsonFile<AppSettings>(SETTINGS_FILE);
  if (!settings) return;

  const keys: Array<keyof AppSettings> = ['botToken', 'notifyChatId', 'botReceiverEnabled'];
  const insert = database.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `);
  const now = Date.now();

  const transaction = database.transaction(() => {
    for (const key of keys) {
      const value = settings[key];
      if (value === undefined) continue;
      insert.run(key, JSON.stringify(value), now);
    }
    markMigration(database, SETTINGS_MIGRATION);
  });

  transaction();
}

function importGroups(database: Database.Database): void {
  if (hasMigration(database, GROUPS_MIGRATION)) return;
  const row = database.prepare('SELECT COUNT(*) AS count FROM groups').get() as { count: number };
  if (row.count > 0) {
    markMigration(database, GROUPS_MIGRATION);
    return;
  }

  const config = readJsonFile<GroupsConfig>(GROUPS_FILE);
  if (!config?.groups?.length) return;

  const insert = database.prepare(`
    INSERT OR REPLACE INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `);
  const now = Date.now();

  const transaction = database.transaction(() => {
    for (const group of config.groups) {
      insert.run({
        id: group.id,
        name: group.name,
        role: group.role,
        createdAt: now,
        updatedAt: now,
      });
    }
    markMigration(database, GROUPS_MIGRATION);
  });

  transaction();
}

function importShareTokens(database: Database.Database): void {
  if (hasMigration(database, SHARE_TOKENS_MIGRATION)) return;
  const row = database.prepare('SELECT COUNT(*) AS count FROM share_tokens').get() as { count: number };
  if (row.count > 0) {
    markMigration(database, SHARE_TOKENS_MIGRATION);
    return;
  }

  const tokens = readJsonFile<ShareToken[]>(SHARE_TOKENS_FILE);
  if (!tokens?.length) return;

  const insert = database.prepare(`
    INSERT OR REPLACE INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, revoked_at)
    VALUES (@token, @targetType, @folderPath, @fileId, @groupId, @expiresAt, @createdAt, NULL)
  `);

  const transaction = database.transaction(() => {
    for (const token of tokens) {
      insert.run({
        ...token,
        targetType: token.targetType ?? 'folder',
        fileId: token.fileId ?? null,
      });
    }
    markMigration(database, SHARE_TOKENS_MIGRATION);
  });

  transaction();
}

function importChunkSessions(database: Database.Database): void {
  if (hasMigration(database, CHUNK_SESSIONS_MIGRATION)) return;
  const sessionCount = database.prepare('SELECT COUNT(*) AS count FROM chunk_sessions').get() as { count: number };
  const messageCount = database.prepare('SELECT COUNT(*) AS count FROM chunk_session_messages').get() as { count: number };
  if (sessionCount.count > 0 || messageCount.count > 0) {
    markMigration(database, CHUNK_SESSIONS_MIGRATION);
    return;
  }

  const sessions = readJsonFile<Record<string, ChunkSession>>(CHUNK_SESSIONS_FILE);
  if (!sessions || Object.keys(sessions).length === 0) return;

  const insertSession = database.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @status, @createdAt, @updatedAt
    )
  `);
  const insertMessage = database.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);

  const transaction = database.transaction(() => {
    for (const session of Object.values(sessions)) {
      insertSession.run({
        ...session,
        chunkSize: session.chunkSize ?? null,
      });
      for (const [chunkIndex, messageId] of Object.entries(session.chunkMessageIds)) {
        insertMessage.run(session.uploadId, Number(chunkIndex), messageId);
      }
    }
    markMigration(database, CHUNK_SESSIONS_MIGRATION);
  });

  transaction();
}

function importUploadQueue(database: Database.Database): void {
  if (hasMigration(database, UPLOAD_QUEUE_MIGRATION)) return;
  const row = database.prepare('SELECT COUNT(*) AS count FROM upload_queue').get() as { count: number };
  if (row.count > 0) {
    markMigration(database, UPLOAD_QUEUE_MIGRATION);
    return;
  }

  const items = readJsonFile<QueueItem[]>(UPLOAD_QUEUE_FILE);
  if (!items?.length) return;

  const insert = database.prepare(`
    INSERT OR REPLACE INTO upload_queue (
      id, filename, path, size, mime_type, priority, status, retry_count, error_message,
      chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
    ) VALUES (
      @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
      @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
    )
  `);

  const transaction = database.transaction(() => {
    for (const item of items) {
      insert.run({
        ...item,
        updatedAt: item.completedAt ?? item.startedAt ?? item.createdAt,
      });
    }
    markMigration(database, UPLOAD_QUEUE_MIGRATION);
  });

  transaction();
}

function recoverUploadQueue(database: Database.Database): void {
  if (hasMigration(database, QUEUE_RECOVERY_MIGRATION)) return;

  const transaction = database.transaction(() => {
    database.prepare(`
      UPDATE upload_queue
      SET status = 'pending', updated_at = ?, started_at = NULL
      WHERE status IN ('processing', 'deferred')
    `).run(Date.now());
    markMigration(database, QUEUE_RECOVERY_MIGRATION);
  });

  transaction();
}

function bootstrapLegacyState(database: Database.Database): void {
  importSettings(database);
  importGroups(database);
  importShareTokens(database);
  importChunkSessions(database);
  importUploadQueue(database);
  recoverUploadQueue(database);
}

function getDatabase(): Database.Database {
  if (db) return db;

  ensureDataDir();
  db = new Database(DB_FILE);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  initDb(db);
  bootstrapLegacyState(db);
  return db;
}

export function getStateDb(): Database.Database {
  return getDatabase();
}

export function getStateDbPath(): string {
  return DB_FILE;
}
