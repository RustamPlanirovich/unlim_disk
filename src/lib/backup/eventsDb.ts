import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();
const DB_FILE = path.join(DATA_DIR, 'backup-events.db');

let db: Database.Database | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function initDb(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS backup_events (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      message_id INTEGER,
      timestamp INTEGER NOT NULL,
      filename TEXT,
      path TEXT,
      payload_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_backup_events_group_ts
      ON backup_events(group_id, timestamp DESC);
  `);
}

function getDatabase(): Database.Database {
  if (db) return db;

  ensureDataDir();
  db = new Database(DB_FILE);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initDb(db);
  return db;
}

export interface BackupEventRecord {
  id: string;
  groupId: string;
  eventType: string;
  messageId?: number;
  timestamp: number;
  filename?: string;
  path?: string;
  payload: Record<string, unknown>;
}

export function insertBackupEvent(event: BackupEventRecord): void {
  const database = getDatabase();
  database.prepare(`
    INSERT OR REPLACE INTO backup_events (
      id, group_id, event_type, message_id, timestamp, filename, path, payload_json
    ) VALUES (
      @id, @groupId, @eventType, @messageId, @timestamp, @filename, @path, @payloadJson
    )
  `).run({
    id: event.id,
    groupId: event.groupId,
    eventType: event.eventType,
    messageId: event.messageId ?? null,
    timestamp: event.timestamp,
    filename: event.filename ?? null,
    path: event.path ?? null,
    payloadJson: JSON.stringify(event.payload),
  });
}

/** Where the last finished backup of a group went, and how many copies it left there in all. */
export function getLastCompletedBackup(
  sourceGroupId: string,
): { targetGroupIds: string[]; copied: number; skipped: number } | null {
  const row = getDatabase().prepare(`
    SELECT payload_json FROM backup_events
    WHERE group_id = ? AND event_type = 'backup_completed'
    ORDER BY timestamp DESC LIMIT 1
  `).get(sourceGroupId) as { payload_json: string } | undefined;
  if (!row) return null;
  const payload = JSON.parse(row.payload_json) as { targetGroupIds?: string[]; copied?: number; skipped?: number };
  return { targetGroupIds: payload.targetGroupIds ?? [], copied: payload.copied ?? 0, skipped: payload.skipped ?? 0 };
}

export function getBackupEventsDbPath(): string {
  return DB_FILE;
}
