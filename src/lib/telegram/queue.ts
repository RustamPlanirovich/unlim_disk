import { AsyncLocalStorage } from 'async_hooks';
import { getFloodWaitSeconds } from './floodWait';
import { createLogger } from '../logger';
import { processSingleton } from '@/lib/core/processSingleton';

const logger = createLogger('TelegramQueue');

// One per process — see processSingleton. A copy per chunk meant a backup's
// `run('low', ...)` set a store the pool's copy never read.
export const telegramPriorityStorage = processSingleton(
  'telegramPriorityStorage',
  () => new AsyncLocalStorage<'high' | 'low'>(),
);

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    logger.warn(`Ignoring invalid ${name}="${raw}", using ${fallback}`);
    return fallback;
  }
  return Math.floor(parsed);
}

interface QueueTask<T = any> {
  id: string;
  fn: () => Promise<T>;
  priority: 'high' | 'low';
  resolve: (value: T) => void;
  reject: (err: any) => void;
  addedAt: number;
  floodRetries: number;
  retryOnFlood: boolean;
}

export interface EnqueueOptions {
  /**
   * Whether a FLOOD_WAIT puts the task back in the queue. Off for one step of an
   * iterator: calling `next()` again on a generator that has thrown does not
   * redo the step, it reports the sequence as finished — a download would end
   * early and look complete.
   */
  retryOnFlood?: boolean;
}

/**
 * How often one task goes back in the queue on FLOOD_WAIT before its caller is
 * told. It used to be forever, so the flood handling written into the callers —
 * backoff, give-up limits — never ran.
 */
const MAX_FLOOD_RETRIES = 5;

/**
 * Past this, an interactive request fails instead of waiting: someone is
 * looking at a spinner, and a FLOOD_WAIT of an hour is not worth sitting out.
 */
const HIGH_PRIORITY_MAX_FLOOD_WAIT_S = 30;

class TelegramQueue {
  private activeCount = 0;
  private highPriorityQueue: QueueTask[] = [];
  private lowPriorityQueue: QueueTask[] = [];
  private pauseTimer: NodeJS.Timeout | null = null;

  // Configuration. Defaults are tuned for a single Telegram account; with more
  // accounts in the pool the ceilings can be raised via env.
  //   TELEGRAM_QUEUE_HIGH_CONCURRENCY — parallel interactive requests (UI)
  //   TELEGRAM_QUEUE_LOW_CONCURRENCY  — parallel background requests (upload, backup)
  //   TELEGRAM_QUEUE_LOW_PACING_MS    — minimum gap between the *starts* of two
  //                                     background requests, i.e. their rate
  private readonly maxHighConcurrency = Math.max(1, readPositiveInt('TELEGRAM_QUEUE_HIGH_CONCURRENCY', 4));
  private readonly maxLowConcurrency = Math.max(1, readPositiveInt('TELEGRAM_QUEUE_LOW_CONCURRENCY', 1));
  private readonly lowPriorityPacingMs = readPositiveInt('TELEGRAM_QUEUE_LOW_PACING_MS', 500);
  /**
   * When a background request was last *started*.
   *
   * It used to be when one last *finished*, which turned the pacing gap into a
   * gap between requests rather than a rate: nothing could be dispatched until
   * 120 ms after the previous one came back, so background throughput was one
   * request per pacing interval *plus* one round trip, and
   * TELEGRAM_QUEUE_LOW_CONCURRENCY above could never come into play — a second
   * slot was free but the gate held it shut. Measured from the start, the gap
   * is what it reads as: requests begin no more often than every
   * `lowPriorityPacingMs`, and as many as the concurrency limit allows are in
   * flight at once.
   */
  private lastLowPriorityStartedAt = 0;

  enqueue<T>(fn: () => Promise<T>, priority: 'high' | 'low', options: EnqueueOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const task: QueueTask<T> = {
        id: Math.random().toString(36).substring(7),
        fn,
        priority,
        resolve,
        reject,
        addedAt: Date.now(),
        floodRetries: 0,
        retryOnFlood: options.retryOnFlood ?? true,
      };

      if (priority === 'high') {
        this.highPriorityQueue.push(task);
      } else {
        this.lowPriorityQueue.push(task);
      }

      this.processQueue();
    });
  }

  private processQueue() {
    // There is no queue-wide pause on FLOOD_WAIT any more. A flood belongs to one
    // account, and the pool already records it there: the next task goes to an
    // account that is not flooded, or waits for the one that recovers first. The
    // whole queue used to stop instead — every priority, every account — so one
    // account's FLOOD_WAIT_3600 froze the app for an hour.

    // 1. Process High-Priority Tasks (up to maxHighConcurrency in parallel)
    while (this.highPriorityQueue.length > 0 && this.activeCount < this.maxHighConcurrency) {
      const task = this.highPriorityQueue.shift()!;
      this.runTask(task);
    }

    // 2. Process Low-Priority Tasks
    // Low priority yields entirely to any high-priority task, and starts at most
    // one request per pacing interval up to the concurrency limit.
    while (this.highPriorityQueue.length === 0 && this.lowPriorityQueue.length > 0 && this.activeCount < this.maxLowConcurrency) {
      const timeSinceLastLow = Date.now() - this.lastLowPriorityStartedAt;
      if (timeSinceLastLow < this.lowPriorityPacingMs) {
        const delay = this.lowPriorityPacingMs - timeSinceLastLow;
        if (!this.pauseTimer) {
          this.pauseTimer = setTimeout(() => {
            this.pauseTimer = null;
            this.processQueue();
          }, delay);
        }
        return;
      }

      const task = this.lowPriorityQueue.shift()!;
      this.lastLowPriorityStartedAt = Date.now();
      this.runTask(task);
    }
  }

  private async runTask(task: QueueTask) {
    this.activeCount++;
    // Separates "the request was slow" from "the request waited its turn":
    // without it a stalled queue and a stalled network look identical upstream.
    const waitedMs = Date.now() - task.addedAt;
    if (waitedMs >= 5_000) logger.info(`Task waited ${waitedMs} ms in the ${task.priority} queue`);
    try {
      const result = await task.fn();
      task.resolve(result);
    } catch (err: any) {
      const floodWaitSeconds = getFloodWaitSeconds(err);
      if (floodWaitSeconds !== null) {
        const giveUp = !task.retryOnFlood
          || task.floodRetries >= MAX_FLOOD_RETRIES
          || (task.priority === 'high' && floodWaitSeconds > HIGH_PRIORITY_MAX_FLOOD_WAIT_S);
        if (giveUp) {
          logger.warn(`FLOOD_WAIT ${floodWaitSeconds}s on priority ${task.priority}; returning it to the caller`, {
            retries: task.floodRetries,
          });
          task.reject(err);
          return;
        }

        // Back to the front. The pool has marked the account flooded, so the
        // retry goes elsewhere or waits for it. The `finally` block below
        // releases the slot and reschedules — decrementing here too would drive
        // activeCount negative and silently disable the concurrency limits.
        task.floodRetries++;
        logger.warn(`FLOOD_WAIT ${floodWaitSeconds}s on priority ${task.priority}; retry ${task.floodRetries}/${MAX_FLOOD_RETRIES}`);
        if (task.priority === 'high') {
          this.highPriorityQueue.unshift(task);
        } else {
          this.lowPriorityQueue.unshift(task);
        }

        return;
      }
      task.reject(err);
    } finally {
      this.activeCount--;
      this.processQueue();
    }
  }
}

// One queue per process: its concurrency limits are only limits if there is one.
export const telegramQueue = processSingleton('telegramQueue', () => new TelegramQueue());
