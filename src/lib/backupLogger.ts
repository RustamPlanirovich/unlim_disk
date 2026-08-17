import fs from 'fs';
import path from 'path';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();
const LOG_FILE = path.join(DATA_DIR, 'backup.log');

export type BackupLogLevel = 'info' | 'warn' | 'error';

export interface BackupLogEntry {
  timestamp: number;
  level: BackupLogLevel;
  event: string;
  details?: Record<string, unknown>;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function appendLine(line: string): void {
  ensureDataDir();
  fs.appendFileSync(LOG_FILE, `${line}\n`, 'utf-8');
}

export function logBackupEvent(level: BackupLogLevel, event: string, details: Record<string, unknown> = {}): void {
  const entry: BackupLogEntry = {
    timestamp: Date.now(),
    level,
    event,
    details,
  };

  appendLine(JSON.stringify(entry));
}

export function getBackupLogPath(): string {
  return LOG_FILE;
}
