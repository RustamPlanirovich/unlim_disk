import { processSingleton } from '@/lib/core/processSingleton';
/**
 * In-memory throttle for credential endpoints.
 *
 * Deliberately process-local: this app runs as a single Node process, so a
 * shared store would add a dependency without adding protection. It bounds
 * online password guessing, not a distributed attack.
 */

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
/**
 * Failures allowed per account name across all addresses. Higher than the
 * per-address budget, because anyone can spend it: reaching it locks the account
 * out of password login for the rest of the window.
 */
export const MAX_ACCOUNT_ATTEMPTS = 30;
const MAX_KEYS = 5000;

interface Attempt {
  count: number;
  firstAt: number;
}

const attempts = processSingleton('loginAttempts', () => new Map<string, Attempt>());

function prune(now: number): void {
  for (const [key, attempt] of attempts) {
    if (now - attempt.firstAt > WINDOW_MS) attempts.delete(key);
  }
  // Hard cap so a flood of distinct keys cannot grow the map without bound.
  if (attempts.size > MAX_KEYS) {
    const excess = attempts.size - MAX_KEYS;
    let removed = 0;
    for (const key of attempts.keys()) {
      attempts.delete(key);
      if (++removed >= excess) break;
    }
  }
}

/**
 * Client identity for throttling: the address the reverse proxy saw.
 *
 * The documented nginx setup (docs/devs/runbook.md) overwrites `X-Real-IP` with
 * the peer address and appends that same address to `X-Forwarded-For`. So the
 * trustworthy values are `X-Real-IP` and the *last* `X-Forwarded-For` entry. The
 * first entry is whatever the client sent; keying on it let a guesser start a
 * fresh budget on every request by changing the header.
 *
 * Without a proxy in front, both headers come from the client. The per-account
 * key in the auth route still bounds guessing in that case.
 */
export function getClientKey(req: { headers: { get(name: string): string | null } }): string {
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp !== undefined && realIp !== '') return realIp;
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded !== null) {
    const hops = forwarded.split(',').map(hop => hop.trim()).filter(Boolean);
    const nearest = hops[hops.length - 1];
    if (nearest !== undefined) return nearest;
  }
  return 'unknown';
}

export interface ThrottleResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function checkLoginAttempt(key: string, maxAttempts = MAX_ATTEMPTS): ThrottleResult {
  const now = Date.now();
  prune(now);

  const existing = attempts.get(key);
  if (!existing || now - existing.firstAt > WINDOW_MS) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= maxAttempts) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((existing.firstAt + WINDOW_MS - now) / 1000),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordFailedLogin(key: string): void {
  const now = Date.now();
  const existing = attempts.get(key);
  if (!existing || now - existing.firstAt > WINDOW_MS) {
    attempts.set(key, { count: 1, firstAt: now });
    return;
  }
  existing.count++;
}

export function clearLoginAttempts(key: string): void {
  attempts.delete(key);
}
