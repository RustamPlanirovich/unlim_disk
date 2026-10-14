import fs from 'fs';
import path from 'path';
import { createLogger } from '../logger';
import { getDataDir } from '@/lib/paths';
import { processSingleton } from '@/lib/core/processSingleton';

const logger = createLogger('RateLimiter');

/**
 * Token Bucket Rate Limiter with adaptive backoff for Telegram API
 *
 * Strategy:
 * - Capacity: 20 tokens (files)
 * - Refill rate: 1 token every 2 seconds (30 files/minute)
 * - Dynamic cost: 1 + Math.floor(fileSizeMB / 10)
 * - Adaptive backoff on FloodWaitError: reduces rate by 50%
 */

interface RateLimiterState {
  tokens: number;
  lastRefill: number;
  refillRate: number; // tokens per second
  backoffUntil: number; // timestamp when backoff ends
}

interface WaitForTokenOptions {
  maxCost?: number;
}

const DATA_DIR = getDataDir();
const STATE_FILE = path.join(DATA_DIR, 'rate-limiter-state.json');

const DEFAULT_CAPACITY = 20;
const DEFAULT_REFILL_RATE = 0.5; // 1 token every 2 seconds
const MIN_REFILL_RATE = 0.1; // minimum during backoff
const SAVE_INTERVAL_MS = 1000; // coalesce bucket writes

class RateLimiter {
  private state: RateLimiterState;
  private capacity: number;
  private savePending = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.capacity = DEFAULT_CAPACITY;
    this.state = this.loadState();
  }

  private loadState(): RateLimiterState {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const data = fs.readFileSync(STATE_FILE, 'utf-8');
        const state = JSON.parse(data) as RateLimiterState;

        // Refill tokens based on time elapsed since last refill
        const now = Date.now();
        const elapsedSeconds = (now - state.lastRefill) / 1000;
        const tokensToAdd = elapsedSeconds * state.refillRate;
        state.tokens = Math.min(this.capacity, state.tokens + tokensToAdd);
        state.lastRefill = now;

        return state;
      }
    } catch (err) {
      logger.warn('Failed to load state', { message: err instanceof Error ? err.message : String(err) });
    }

    return {
      tokens: this.capacity,
      lastRefill: Date.now(),
      refillRate: DEFAULT_REFILL_RATE,
      backoffUntil: 0,
    };
  }

  /**
   * Persists the bucket at most once per SAVE_INTERVAL_MS.
   *
   * The state changes on every token grant, so writing synchronously turned a
   * hot path into one fsync per upload chunk. A trailing write is enough: the
   * timer serialises whatever the state is when it fires, and a lost sub-second
   * window only costs a few tokens after an unclean shutdown, which `loadState`
   * refills anyway.
   */
  private saveState(): void {
    if (this.savePending) return;
    this.savePending = true;

    this.saveTimer = setTimeout(() => {
      this.savePending = false;
      this.saveTimer = null;
      this.writeStateNow();
    }, SAVE_INTERVAL_MS);

    // Never keep the process alive just to flush the bucket.
    this.saveTimer.unref?.();
  }

  private writeStateNow(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tempFile = STATE_FILE + '.tmp';
      fs.writeFileSync(tempFile, JSON.stringify(this.state, null, 2), 'utf-8');
      fs.renameSync(tempFile, STATE_FILE);
    } catch (err) {
      logger.error('Failed to save state', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Writes any pending state immediately. Call before a planned shutdown. */
  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.savePending) return;
    this.savePending = false;
    this.writeStateNow();
  }

  private refillTokens(): void {
    const now = Date.now();
    const elapsedSeconds = (now - this.state.lastRefill) / 1000;

    // Check if backoff period has ended
    if (this.state.backoffUntil > 0 && now >= this.state.backoffUntil) {
      this.state.refillRate = DEFAULT_REFILL_RATE;
      this.state.backoffUntil = 0;
      logger.info('Backoff ended, restored normal rate');
    }

    const tokensToAdd = elapsedSeconds * this.state.refillRate;
    this.state.tokens = Math.min(this.capacity, this.state.tokens + tokensToAdd);
    this.state.lastRefill = now;
  }

  /**
   * Calculate token cost based on file size
   * Larger files consume more tokens to prevent API overload
   */
  private calculateCost(fileSizeMB: number, options: WaitForTokenOptions = {}): number {
    // Never more than the bucket can hold. The cost grows by a token per 10 MB
    // and the bucket holds 20, so anything from 200 MB up asked for tokens that
    // could never accumulate: waitForToken looped forever, ignoring pause, and a
    // backup or a WebDAV PUT that met such a file simply stopped.
    const baseCost = Math.min(this.capacity, 1 + Math.floor(fileSizeMB / 10));
    const maxCost = options.maxCost;
    if (maxCost !== undefined && Number.isFinite(maxCost) && maxCost > 0) {
      return Math.max(1, Math.min(baseCost, Math.floor(maxCost)));
    }
    return baseCost;
  }

  /**
   * Wait for available tokens before proceeding
   * Returns immediately if tokens are available, otherwise waits
   */
  async waitForToken(fileSizeMB: number, options: WaitForTokenOptions = {}): Promise<void> {
    const cost = this.calculateCost(fileSizeMB, options);

    while (true) {
      this.refillTokens();

      if (this.state.tokens >= cost) {
        this.state.tokens -= cost;
        this.saveState();
        return;
      }

      // Calculate wait time until enough tokens are available
      const tokensNeeded = cost - this.state.tokens;
      const waitMs = (tokensNeeded / this.state.refillRate) * 1000;

      logger.info(`Waiting ${Math.ceil(waitMs / 1000)}s for tokens`, { cost, fileSizeMB: fileSizeMB.toFixed(1) });

      await new Promise(resolve => setTimeout(resolve, Math.min(waitMs, 5000)));
    }
  }

  /**
   * Apply backoff when FloodWaitError is received
   * Reduces refill rate by 50% for the specified duration
   */
  applyBackoff(waitSeconds: number): void {
    const now = Date.now();
    this.state.refillRate = Math.max(MIN_REFILL_RATE, this.state.refillRate * 0.5);
    this.state.backoffUntil = now + (waitSeconds * 1000);

    logger.info('Applied backoff', { rate: this.state.refillRate.toFixed(3), waitSeconds });

    this.saveState();
  }

  /**
   * Get current rate limiter status
   */
  getStatus(): { tokens: number; capacity: number; refillRate: number; inBackoff: boolean } {
    this.refillTokens();
    return {
      tokens: Math.floor(this.state.tokens * 10) / 10,
      capacity: this.capacity,
      refillRate: this.state.refillRate,
      inBackoff: this.state.backoffUntil > Date.now(),
    };
  }

  /**
   * Reset rate limiter to default state (for testing)
   */
  reset(): void {
    this.state = {
      tokens: this.capacity,
      lastRefill: Date.now(),
      refillRate: DEFAULT_REFILL_RATE,
      backoffUntil: 0,
    };
    this.saveState();
  }
}

// One token bucket per process — see processSingleton.
export function getRateLimiter(): RateLimiter {
  return processSingleton('rateLimiter', () => new RateLimiter());
}
