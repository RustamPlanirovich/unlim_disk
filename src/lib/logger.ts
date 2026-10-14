import fs from 'fs';
import path from 'path';
import { getDataDir } from '@/lib/paths';
import { processSingleton } from '@/lib/core/processSingleton';

const DATA_DIR = getDataDir();
const LOG_FILE = path.join(DATA_DIR, 'app.log');
const MAX_LOG_SIZE = 10 * 1024 * 1024; // 10MB

/**
 * How much may wait in memory for the disk. Past this, new lines are counted
 * and dropped rather than queued, and the count is logged once the disk keeps
 * up again: a stalled disk must not turn into a process out of memory.
 */
const MAX_PENDING_BYTES = 8 * 1024 * 1024;

/** How deep meta is walked before the rest is summarised. */
const MAX_META_DEPTH = 8;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  module: string;
  message: string;
  meta?: Record<string, unknown>;
}

/**
 * Lines waiting to be appended, and whether a flush is under way.
 *
 * Every log line used to be a synchronous stat plus a synchronous append —
 * two blocking syscalls on the event loop per line, which under load (a backup
 * logs per file, an upload per chunk) stalled every request in the process for
 * the duration. Lines are now queued and appended in batches by one flusher at
 * a time, which keeps them in order. Process-wide (see processSingleton): one
 * queue per route chunk would mean several flushers appending to the same file
 * concurrently, interleaving their batches.
 */
interface LogSink {
  pending: string[];
  pendingBytes: number;
  dropped: number;
  flushing: boolean;
  dirReady: boolean;
  exitHookInstalled: boolean;
}

const sink = processSingleton<LogSink>('logger-sink', () => ({
  pending: [],
  pendingBytes: 0,
  dropped: 0,
  flushing: false,
  dirReady: false,
  exitHookInstalled: false,
}));

function droppedNotice(count: number): string {
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level: 'warn',
    module: 'logger',
    message: 'Log lines dropped: the log file could not keep up',
    meta: { dropped: count },
  };
  return JSON.stringify(entry) + '\n';
}

/** Takes everything queued, the dropped-lines notice included, as one string. */
function takePending(): string {
  let batch = sink.pending.join('');
  if (sink.dropped > 0) {
    batch += droppedNotice(sink.dropped);
    sink.dropped = 0;
  }
  sink.pending = [];
  sink.pendingBytes = 0;
  return batch;
}

/**
 * Renames a full log to `.1` before appending. Checked once per batch rather
 * than per line; the file is stat'ed every time, not tracked in memory, because
 * other processes (scripts, the WebDAV bridge) may append to it too.
 */
async function rotateIfNeeded(): Promise<void> {
  try {
    const stat = await fs.promises.stat(LOG_FILE);
    if (stat.size >= MAX_LOG_SIZE) {
      await fs.promises.rename(LOG_FILE, LOG_FILE + '.1');
    }
  } catch {
    // No file yet, or rotation failed: neither may block logging.
  }
}

async function appendBatch(batch: string): Promise<void> {
  if (!sink.dirReady) {
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    sink.dirReady = true;
  }
  await rotateIfNeeded();
  await fs.promises.appendFile(LOG_FILE, batch, 'utf-8');
}

async function flush(): Promise<void> {
  try {
    while (sink.pending.length > 0 || sink.dropped > 0) {
      const batch = takePending();
      try {
        await appendBatch(batch);
      } catch {
        // logging must never throw; this batch is lost, the next one may land
        sink.dirReady = false;
      }
    }
  } finally {
    sink.flushing = false;
  }
}

/**
 * Writes whatever is still queued, synchronously — the only kind of write an
 * 'exit' listener gets to finish. A batch already handed to an async append is
 * not repeated here: it has most likely landed, and writing it twice would be
 * worse than the small chance of losing it.
 */
function flushSync(): void {
  if (sink.pending.length === 0 && sink.dropped === 0) return;
  try {
    const batch = takePending();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    try {
      if (fs.statSync(LOG_FILE).size >= MAX_LOG_SIZE) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    } catch {
      // as in rotateIfNeeded
    }
    fs.appendFileSync(LOG_FILE, batch, 'utf-8');
  } catch {
    // logging must never throw
  }
}

/**
 * Only 'exit': it covers a normal end and process.exit(), and installing signal
 * handlers here would change how the process reacts to SIGINT/SIGTERM — which
 * is not a logger's decision. A signal that kills the process outright loses
 * at most the lines of the last few milliseconds.
 */
function installExitFlush(): void {
  if (sink.exitHookInstalled) return;
  sink.exitHookInstalled = true;
  try {
    process.once('exit', flushSync);
  } catch {
    // A runtime without process events still logs, it just cannot flush on exit.
  }
}

function enqueue(line: string): void {
  if (sink.pendingBytes + line.length > MAX_PENDING_BYTES) {
    sink.dropped++;
  } else {
    sink.pending.push(line);
    sink.pendingBytes += line.length;
  }
  installExitFlush();
  if (sink.flushing) return;
  sink.flushing = true;
  // Deferred so that the lines logged in the same tick go out as one append.
  setImmediate(() => { void flush(); });
}

/**
 * Turns meta into something JSON.stringify writes faithfully and cannot throw on.
 *
 * Plain JSON.stringify got three things wrong. An Error's message and stack are
 * not enumerable, so `{ err }` was written as `{"err":{}}` — every failure the
 * pool logged that way lost what had failed. A BigInt (gramjs ids, Postgres
 * bigint counts) made it throw, and the throw was swallowed with the whole
 * entry. A circular reference did the same. Errors are expanded at any depth,
 * BigInts become strings, and cycles and over-deep branches are summarised.
 */
function toLoggable(value: unknown, ancestors: Set<object>, depth: number): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value === null || typeof value !== 'object') return value;

  if (ancestors.has(value)) return '[Circular]';
  if (depth >= MAX_META_DEPTH) return Array.isArray(value) ? '[Array]' : '[Object]';

  ancestors.add(value);
  try {
    // A Buffer would otherwise come out as every one of its bytes in a list.
    if (ArrayBuffer.isView(value)) return `[${value.constructor.name} ${value.byteLength} bytes]`;
    if (value instanceof Error) return serializeError(value, ancestors, depth);
    if (Array.isArray(value)) return value.map(item => toLoggable(item, ancestors, depth + 1) ?? null);
    if (value instanceof Map) {
      return Object.fromEntries([...value.entries()].map(([key, item]) => [String(key), toLoggable(item, ancestors, depth + 1)]));
    }
    if (value instanceof Set) return [...value].map(item => toLoggable(item, ancestors, depth + 1) ?? null);

    const toJSON: unknown = Reflect.get(value, 'toJSON');
    if (typeof toJSON === 'function') {
      return toLoggable(toJSON.call(value), ancestors, depth + 1);
    }

    return ownProperties(value, ancestors, depth);
  } catch {
    return '[Unserializable]';
  } finally {
    ancestors.delete(value);
  }
}

/** Own enumerable properties, each read on its own: a throwing getter loses only itself. */
function ownProperties(value: object, ancestors: Set<object>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    try {
      out[key] = toLoggable(Reflect.get(value, key), ancestors, depth + 1);
    } catch {
      out[key] = '[Unreadable]';
    }
  }
  return out;
}

/**
 * name, message, stack and code, plus whatever else the error carries: a
 * gramjs RPCError its `errorMessage`, a pg error its `detail` and `constraint`,
 * a system error its `syscall` and `path`. `cause` is followed.
 */
function serializeError(error: Error, ancestors: Set<object>, depth: number): Record<string, unknown> {
  const out = ownProperties(error, ancestors, depth);
  out['name'] = error.name;
  out['message'] = error.message;
  if (error.stack !== undefined) out['stack'] = error.stack;
  const code: unknown = Reflect.get(error, 'code');
  if (code !== undefined) out['code'] = toLoggable(code, ancestors, depth + 1);
  if (error.cause !== undefined) out['cause'] = toLoggable(error.cause, ancestors, depth + 1);
  return out;
}

function serializeEntry(entry: LogEntry): string {
  const { ts, level, module, message } = entry;
  try {
    const out: Record<string, unknown> = { ts, level, module, message };
    if (entry.meta !== undefined) out['meta'] = toLoggable(entry.meta, new Set(), 0);
    return JSON.stringify(out) + '\n';
  } catch (error) {
    // Still the entry, without what could not be written: losing the message
    // as well would hide that anything happened at all.
    const metaError = error instanceof Error ? error.message : String(error);
    return JSON.stringify({ ts, level, module, message, metaError }) + '\n';
  }
}

function write(entry: LogEntry): void {
  try {
    enqueue(serializeEntry(entry));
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
