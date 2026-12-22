import "@/lib/env";
import { TelegramClient } from "telegram";
import { getSessionPool } from "./pool";
import { deleteStoredTelegramSession } from "./sessionStorage";
import { createLogger } from "@/lib/logger";

const logger = createLogger("TelegramClient");

/**
 * True when the error means the Telegram session/auth key is no longer valid
 * (revoked, expired, or generated for a different DC).
 */
export function isAuthKeyError(error: unknown): boolean {
  const msg = error && typeof error === 'object'
    ? String((error as { errorMessage?: string; message?: string }).errorMessage
        ?? (error as { message?: string }).message ?? '')
    : String(error ?? '');
  return msg.includes('AUTH_KEY_UNREGISTERED')
    || msg.includes('AUTH_KEY_INVALID')
    || msg.includes('SESSION_REVOKED')
    || msg.includes('SESSION_EXPIRED')
    || msg.includes('USER_DEACTIVATED');
}

/**
 * Reacts to an auth-key error that reached a caller. Returns true when it tore
 * the whole pool down, false when other accounts remain. Safe to call repeatedly.
 *
 * The pool has already dealt with the account the error came from: every
 * pooled call records its failure against the account that made it, which marks
 * that one invalid and disconnects it (TelegramSessionPool.noteFailure). This
 * used to disconnect every account and delete the stored session regardless, so
 * one revoked key out of several stopped all Telegram traffic — and as nothing
 * reset the pool, the next request simply reconnected everyone, the dead key
 * included. Now the teardown happens only when no usable account is left, and
 * then it still drops the stored session so the next login starts clean.
 */
export async function handleDeadSession(): Promise<boolean> {
  const pool = getSessionPool();
  if (pool.hasUsableSession()) {
    logger.warn('Auth key error on one account; the other sessions stay connected');
    return false;
  }
  logger.error('No usable Telegram session left; disconnecting the pool');
  deleteStoredTelegramSession();
  await resetTelegramClient();
  return true;
}

export const resetTelegramClient = async () => {
  const pool = getSessionPool();
  await pool.disconnectAll();
};

export const getTelegramClient = async (): Promise<TelegramClient> => {
  const pool = getSessionPool();
  await pool.initialize();
  return pool.getProxyClient();
};

/**
 * Runs a call against each pooled session until one accepts it.
 *
 * For calls where the accounts are not interchangeable — editing a message is
 * the case that matters, since only its author may. See
 * `TelegramSessionPool.runAcrossSessions`.
 */
/** See TelegramSessionPool.withSession: several calls on one account, queued once. */
export async function withTelegramSession<T>(
  run: (client: TelegramClient) => Promise<T>,
  label?: string,
  /** The groups `run` works with: a basic group ties it to one account, see needsHomeAccount. */
  groupIds?: string[],
): Promise<T> {
  const pool = getSessionPool();
  await pool.initialize();
  return pool.withSession<T>(run, label, groupIds);
}

export async function runAcrossSessions<T>(
  run: (client: TelegramClient) => Promise<T>,
  shouldTryNext: (error: unknown) => boolean,
  label?: string,
  groupId?: string,
): Promise<T> {
  return getSessionPool().runAcrossSessions<T>(run, shouldTryNext, label, groupId);
}
