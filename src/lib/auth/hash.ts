import crypto from 'crypto';

/**
 * Password hashing.
 *
 * Current format:  pbkdf2$<iterations>$<salt-hex>$<hash-hex>
 * Legacy format:   <salt-hex>:<hash-hex>          (PBKDF2-SHA512, 1000 rounds)
 *
 * Legacy hashes stay verifiable so existing accounts keep working; call
 * `needsRehash()` after a successful login to upgrade them transparently.
 */

const DIGEST = 'sha512';
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

/** OWASP 2023 recommendation for PBKDF2-HMAC-SHA512. */
const ITERATIONS = 210_000;
const LEGACY_ITERATIONS = 1000;

function derive(password: string, salt: string, iterations: number): string {
  return crypto.pbkdf2Sync(password, salt, iterations, KEY_LENGTH, DIGEST).toString('hex');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const hash = derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (stored.startsWith('pbkdf2$')) {
    const [, iterationsRaw, salt, hash] = stored.split('$');
    const iterations = Number(iterationsRaw);
    if (!Number.isInteger(iterations) || iterations <= 0 || !salt || !hash) return false;
    return timingSafeEqualHex(derive(password, salt, iterations), hash);
  }

  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  return timingSafeEqualHex(derive(password, salt, LEGACY_ITERATIONS), hash);
}

/** True when `stored` uses an outdated format or iteration count. */
export function needsRehash(stored: string): boolean {
  if (!stored.startsWith('pbkdf2$')) return true;
  const iterations = Number(stored.split('$')[1]);
  return !Number.isInteger(iterations) || iterations < ITERATIONS;
}

/**
 * Constant-time comparison for plain secrets (admin password, shared tokens).
 */
export function secretsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) {
    // Still burn a comparison so the timing does not leak the length.
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
