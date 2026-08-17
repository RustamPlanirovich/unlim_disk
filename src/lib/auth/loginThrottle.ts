/**
 * In-memory throttle for credential endpoints.
 *
 * Deliberately process-local: this app runs as a single Node process, so a
 * shared store would add a dependency without adding protection. It bounds
 * online password guessing, not a distributed attack.
 */

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const MAX_KEYS = 5000;

interface Attempt {
  count: number;
  firstAt: number;
}

const attempts = new Map<string, Attempt>();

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

/** Client identity for throttling: the proxy-forwarded IP when present. */
export function getClientKey(req: { headers: { get(name: string): string | null } }): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]!.trim();
  return req.headers.get('x-real-ip') || 'unknown';
}

export interface ThrottleResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function checkLoginAttempt(key: string): ThrottleResult {
  const now = Date.now();
  prune(now);

  const existing = attempts.get(key);
  if (!existing || now - existing.firstAt > WINDOW_MS) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= MAX_ATTEMPTS) {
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
