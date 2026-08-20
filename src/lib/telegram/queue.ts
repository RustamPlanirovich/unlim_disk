import { AsyncLocalStorage } from 'async_hooks';
import { getFloodWaitSeconds } from './floodWait';
import { createLogger } from '../logger';

const logger = createLogger('TelegramQueue');

export const telegramPriorityStorage = new AsyncLocalStorage<'high' | 'low'>();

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
}

class TelegramQueue {
  private activeCount = 0;
  private highPriorityQueue: QueueTask[] = [];
  private lowPriorityQueue: QueueTask[] = [];
  private pauseTimer: NodeJS.Timeout | null = null;
  private pauseUntil = 0;

  // Configuration. Defaults are tuned for a single Telegram account; with more
  // accounts in the pool the ceilings can be raised via env.
  //   TELEGRAM_QUEUE_HIGH_CONCURRENCY — parallel interactive requests (UI)
  //   TELEGRAM_QUEUE_LOW_CONCURRENCY  — parallel background requests (upload, backup)
  //   TELEGRAM_QUEUE_LOW_PACING_MS    — minimum gap between background requests
  private readonly maxHighConcurrency = Math.max(1, readPositiveInt('TELEGRAM_QUEUE_HIGH_CONCURRENCY', 4));
  private readonly maxLowConcurrency = Math.max(1, readPositiveInt('TELEGRAM_QUEUE_LOW_CONCURRENCY', 1));
  private readonly lowPriorityPacingMs = readPositiveInt('TELEGRAM_QUEUE_LOW_PACING_MS', 500);
  private lastLowPriorityCompletedAt = 0;

  enqueue<T>(fn: () => Promise<T>, priority: 'high' | 'low'): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const task: QueueTask<T> = {
        id: Math.random().toString(36).substring(7),
        fn,
        priority,
        resolve,
        reject,
        addedAt: Date.now(),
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
    const now = Date.now();

    // Check if queue is paused (e.g. during FLOOD_WAIT)
    if (now < this.pauseUntil) {
      const waitTime = this.pauseUntil - now;
      if (!this.pauseTimer) {
        this.pauseTimer = setTimeout(() => {
          this.pauseTimer = null;
          this.processQueue();
        }, waitTime);
      }
      return;
    }

    // 1. Process High-Priority Tasks (up to maxHighConcurrency in parallel)
    while (this.highPriorityQueue.length > 0 && this.activeCount < this.maxHighConcurrency) {
      const task = this.highPriorityQueue.shift()!;
      this.runTask(task);
    }

    // 2. Process Low-Priority Tasks
    // Low priority yields entirely to any high-priority tasks, and runs one at a time with pacing
    if (this.highPriorityQueue.length === 0 && this.lowPriorityQueue.length > 0 && this.activeCount < this.maxLowConcurrency) {
      const timeSinceLastLow = now - this.lastLowPriorityCompletedAt;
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
        const waitMs = (floodWaitSeconds + 2) * 1000;
        logger.warn(`FLOOD_WAIT detected on priority ${task.priority}. Pausing queue for ${floodWaitSeconds + 2}s.`);
        this.pauseUntil = Date.now() + waitMs;

        // Re-enqueue task to be retried. The `finally` block below releases the
        // slot and reschedules — decrementing here too would drive activeCount
        // negative and silently disable the concurrency limits.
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
      if (task.priority === 'low') {
        this.lastLowPriorityCompletedAt = Date.now();
      }
      this.processQueue();
    }
  }
}

export const telegramQueue = new TelegramQueue();
