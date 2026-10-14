import "@/lib/env";
import { TelegramClient } from "telegram";
import { getSessionPool } from "./pool";
import { deleteStoredTelegramSession } from "./sessionStorage";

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
 * Handle a dead session: tear down the cached client and drop the stored
 * session file so the next login starts clean. Safe to call repeatedly.
 */
export async function handleDeadSession(): Promise<void> {
  deleteStoredTelegramSession();
  await resetTelegramClient();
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
): Promise<T> {
  const pool = getSessionPool();
  await pool.initialize();
  return pool.withSession<T>(run, label);
}

export async function runAcrossSessions<T>(
  run: (client: TelegramClient) => Promise<T>,
  shouldTryNext: (error: unknown) => boolean,
  label?: string,
): Promise<T> {
  return getSessionPool().runAcrossSessions<T>(run, shouldTryNext, label);
}
