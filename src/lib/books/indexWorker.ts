import { createLogger } from '@/lib/logger';
import { WorkerLease } from '@/lib/state/lease';
import { telegramPriorityStorage } from '@/lib/telegram/queue';
import { processBookIndexJobs } from './indexer';
import { checkpointBookSearchDb } from './searchDb';

const logger = createLogger('book-index-worker');
const POLL_INTERVAL_MS = 2_000;
const JOB_BATCH_SIZE = parsePositiveInt(process.env['BOOK_INDEX_WORKER_BATCH'], 128);

/** How often the worker truncates the search database's write-ahead log. */
const WAL_CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;
/** Below this, a checkpoint is not worth the write amplification. */
const WAL_CHECKPOINT_MIN_BYTES = 64 * 1024 * 1024;

export interface BookIndexWorkerStatus {
  running: boolean;
  paused: boolean;
  processing: boolean;
  /** False while another process still owns the lease; the worker keeps retrying. */
  hasLease: boolean;
  lastTickAt: number | null;
  lastProcessed: number;
  lastCompleted: number;
  lastFailed: number;
  lastError: string;
}

export interface BookIndexWorkerAutostartResult {
  enabled: boolean;
  reason: string;
  status: BookIndexWorkerStatus;
}

class BookIndexWorker {
  private readonly lease = new WorkerLease('book-index-worker');
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private paused = false;
  private processing = false;
  private waitingForLease = false;
  private lastTickAt: number | null = null;
  private lastWalCheckpointAt = 0;
  private lastProcessed = 0;
  private lastCompleted = 0;
  private lastFailed = 0;
  private lastError = '';

  start(): BookIndexWorkerStatus {
    if (this.running) return this.getStatus();

    // The lease is acquired lazily in tick(), not here: on a restart the dying
    // process can still hold it for up to its TTL, and a one-shot acquire would
    // leave this process idle forever once that lease expired unclaimed.
    this.running = true;
    this.paused = false;
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error);
        logger.error('Worker tick failed', { message: this.lastError });
      });
    }, POLL_INTERVAL_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    this.tick().catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error);
      logger.error('Initial worker tick failed', { message: this.lastError });
    });
    logger.info('Started');
    return this.getStatus();
  }

  stop(): BookIndexWorkerStatus {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    this.processing = false;
    this.waitingForLease = false;
    this.lease.release();
    logger.info('Stopped');
    return this.getStatus();
  }

  pause(): BookIndexWorkerStatus {
    this.paused = true;
    logger.info('Paused');
    return this.getStatus();
  }

  resume(): BookIndexWorkerStatus {
    this.paused = false;
    logger.info('Resumed');
    if (this.running) {
      this.tick().catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error);
      });
    }
    return this.getStatus();
  }

  getStatus(): BookIndexWorkerStatus {
    return {
      running: this.running,
      paused: this.paused,
      processing: this.processing,
      hasLease: this.lease.isHeld(),
      lastTickAt: this.lastTickAt,
      lastProcessed: this.lastProcessed,
      lastCompleted: this.lastCompleted,
      lastFailed: this.lastFailed,
      lastError: this.lastError,
    };
  }

  private async tick(): Promise<void> {
    if (!this.running || this.paused || this.processing) return;
    if (!this.acquireLease()) return;
    this.processing = true;
    this.lastTickAt = Date.now();
    try {
      // Background priority, like every other worker here. At 'high' the batch
      // competes with interactive requests (book covers) for the same four
      // Telegram slots and starves them while a large queue drains.
      const result = await telegramPriorityStorage.run('low', () => processBookIndexJobs(JOB_BATCH_SIZE));
      this.lastProcessed = result.processed;
      this.lastCompleted = result.completed;
      this.lastFailed = result.failed;
      this.lastError = result.disabled ? 'Embedding provider disabled' : '';
      if (result.processed > 0) {
        logger.info('Processed jobs', {
          processed: result.processed,
          completed: result.completed,
          failed: result.failed,
          disabled: result.disabled,
        });
      }
    } finally {
      this.processing = false;
      this.maybeCheckpointWal();
    }
  }

  /**
   * Takes the lease, retrying on every tick until the previous holder's lease
   * expires. Logs only on transitions so a long wait cannot flood the log.
   */
  private acquireLease(): boolean {
    if (this.lease.isHeld()) return true;
    if (!this.lease.acquire()) {
      if (!this.waitingForLease) {
        this.waitingForLease = true;
        logger.info('Another process holds the book-index-worker lease, retrying');
      }
      this.lastError = 'Waiting for the book-index-worker lease';
      return false;
    }
    if (this.waitingForLease) {
      this.waitingForLease = false;
      logger.info('Acquired the book-index-worker lease');
    }
    this.lastError = '';
    return true;
  }

  /**
   * Keeps the search database's WAL from growing without bound. Runs between
   * batches, never during one, so it cannot contend with an active write.
   */
  private maybeCheckpointWal(): void {
    const now = Date.now();
    if (now - this.lastWalCheckpointAt < WAL_CHECKPOINT_INTERVAL_MS) return;
    this.lastWalCheckpointAt = now;

    try {
      const sizeBefore = checkpointBookSearchDb();
      if (sizeBefore >= WAL_CHECKPOINT_MIN_BYTES) {
        logger.info('Checkpointed search WAL', { sizeBeforeMb: Math.round(sizeBefore / 1024 / 1024) });
      }
    } catch (error) {
      logger.warn('WAL checkpoint failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __bookIndexWorker: BookIndexWorker | undefined;
}

export function getBookIndexWorker(): BookIndexWorker {
  if (!globalThis.__bookIndexWorker) {
    globalThis.__bookIndexWorker = new BookIndexWorker();
  }
  return globalThis.__bookIndexWorker;
}

export function shouldAutostartBookIndexWorker(): boolean {
  const value = process.env['BOOK_INDEX_WORKER_AUTOSTART']?.trim().toLowerCase();
  if (value === '1' || value === 'true' || value === 'yes' || value === 'on') return true;
  if (value === '0' || value === 'false' || value === 'no' || value === 'off') return false;
  return process.env['NODE_ENV'] === 'production';
}

export function autostartBookIndexWorker(): BookIndexWorkerAutostartResult {
  const workerInstance = getBookIndexWorker();
  if (!shouldAutostartBookIndexWorker()) {
    return {
      enabled: false,
      reason: 'disabled',
      status: workerInstance.getStatus(),
    };
  }

  const status = workerInstance.start();
  return {
    enabled: status.running,
    reason: status.hasLease ? 'started' : 'started-awaiting-lease',
    status,
  };
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(2048, Math.floor(parsed));
}
