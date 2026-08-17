import fs from 'fs';
import path from 'path';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();
const LOG_FILE = path.join(DATA_DIR, 'upload-errors.log');

export type UploadLogLevel = 'error' | 'warn' | 'info';

export function logUploadEvent(level: UploadLogLevel, message: string, meta?: Record<string, unknown>): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      message,
      ...(meta ? { meta } : {}),
    });

    fs.appendFileSync(LOG_FILE, `${entry}\n`, 'utf-8');
  } catch {
    // logging must never block upload flow
  }
}
