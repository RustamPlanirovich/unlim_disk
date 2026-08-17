import fs from 'fs';
import path from 'path';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();
const LOG_FILE = path.join(DATA_DIR, 'app.log');
const MAX_LOG_SIZE = 10 * 1024 * 1024; // 10MB

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  module: string;
  message: string;
  meta?: Record<string, unknown>;
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function rotatIfNeeded(): void {
  try {
    if (fs.existsSync(LOG_FILE)) {
      const stat = fs.statSync(LOG_FILE);
      if (stat.size >= MAX_LOG_SIZE) {
        fs.renameSync(LOG_FILE, LOG_FILE + '.1');
      }
    }
  } catch {
    // rotation failure must never block logging
  }
}

function write(entry: LogEntry): void {
  try {
    ensureDataDir();
    rotatIfNeeded();
    fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n', 'utf-8');
  } catch {
    // logging must never throw
  }
}

function log(level: LogLevel, module: string, message: string, meta?: Record<string, unknown>): void {
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level,
    module,
    message,
    ...(meta ? { meta } : {}),
  };

  write(entry);

  // Mirror to console in development
  if (process.env['NODE_ENV'] !== 'production') {
    const prefix = `[${entry.module}]`;
    if (level === 'error') console.error(prefix, message, meta ?? '');
    else if (level === 'warn') console.warn(prefix, message, meta ?? '');
    else console.log(prefix, message, meta ?? '');
  }
}

export function createLogger(module: string) {
  return {
    debug: (message: string, meta?: Record<string, unknown>) => log('debug', module, message, meta),
    info:  (message: string, meta?: Record<string, unknown>) => log('info',  module, message, meta),
    warn:  (message: string, meta?: Record<string, unknown>) => log('warn',  module, message, meta),
    error: (message: string, meta?: Record<string, unknown>) => log('error', module, message, meta),
  };
}

export function getLogPath(): string {
  return LOG_FILE;
}
