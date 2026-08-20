import type { PoolClient } from 'pg';
import { query, withTransaction } from '@/lib/pg/client';
import { ensureDiskIndexSchema } from '@/lib/diskIndex/pgSchema';
import { loadGroups } from '@/lib/groups/storage';
import { GROUP_CAPACITY_BYTES, GROUP_UPLOAD_RESERVE_BYTES, getGroupUsageBytes } from '@/lib/groups/limits';
import { readSettings } from '@/lib/settings/storage';
import { createLogger } from '@/lib/logger';
import { isUsableAsHomeSegment } from './paths';

const logger = createLogger('user-quota');

/** What a user gets when neither their row nor the settings say otherwise. */
export const DEFAULT_USER_QUOTA_BYTES = 100 * 1024 ** 3;

/**
 * How long a reservation survives without being refreshed.
 *
 * Long enough that a genuinely slow upload of a very large file is never killed
 * by it, short enough that an abandoned one does not hold a user's quota
 * hostage for a day. Every chunk refreshes it, so the clock measures silence
 * rather than total duration.
 */
export const RESERVATION_TTL_MS = 6 * 60 * 60 * 1000;

export interface UserSpace {
  username: string;
  groupId: string;
  limitBytes: number;
}

export interface QuotaSnapshot extends UserSpace {
  /** Live files. */
  usedBytes: number;
  /** Soft-deleted files, which still occupy Telegram until they are purged. */
  trashBytes: number;
  /** Uploads in flight that have not produced a row yet. */
  reservedBytes: number;
  /** What another upload may still claim. Never negative. */
  availableBytes: number;
}

export class QuotaError extends Error {
  readonly code: 'USER_QUOTA_EXCEEDED' | 'NO_GROUP_CAPACITY' | 'USERNAME_UNUSABLE';
  readonly snapshot?: QuotaSnapshot;

  constructor(
    code: QuotaError['code'],
    message: string,
    snapshot?: QuotaSnapshot,
  ) {
    super(message);
    this.name = 'QuotaError';
    this.code = code;
    if (snapshot) this.snapshot = snapshot;
  }
}

function defaultLimitBytes(): number {
  const configured = readSettings().defaultUserQuotaBytes;
  return typeof configured === 'number' && configured > 0 ? configured : DEFAULT_USER_QUOTA_BYTES;
}

/** The stored space of a user, or null when they have none yet. */
export async function getUserSpace(username: string): Promise<UserSpace | null> {
  await ensureDiskIndexSchema();
  const rows = await query<{ limit_bytes: number; group_id: string }>(
    'SELECT limit_bytes, group_id FROM user_quotas WHERE username = $1', [username]);
  const row = rows[0];
  if (!row) return null;
  return { username, groupId: row.group_id, limitBytes: Number(row.limit_bytes) };
}

/**
 * How much of a group's capacity is already promised to personal storage.
 *
 * Commitments are summed rather than actual usage: a quota is a promise that the
 * space will be there, so it has to be subtracted the moment it is granted, not
 * as it fills up.
 */
async function committedBytes(groupId: string): Promise<number> {
  const rows = await query<{ total: number }>(
    'SELECT COALESCE(SUM(limit_bytes), 0) AS total FROM user_quotas WHERE group_id = $1', [groupId]);
  return Number(rows[0]?.total ?? 0);
}

/**
 * Picks the group a new personal space is placed in, and pins it there.
 *
 * Pinning is not a simplification, it is a requirement: item ids are unique per
 * group rather than globally, every query here is scoped to one group, and there
 * is no cross-group move. A home spread over two groups could not be listed.
 *
 * The shared library shares the same capacity, so its current usage is
 * subtracted too. That means the shared space can still grow into what was
 * promised to users — an operational reality no arithmetic here can prevent; it
 * surfaces as the group-level upload block that already exists.
 */
async function pickGroupForUser(limitBytes: number): Promise<string> {
  const { groups } = loadGroups();
  const candidates = groups.filter(group => group.role === 'active' || group.role === 'secondary');

  for (const group of candidates) {
    const sharedUsage = await getGroupUsageBytes(group.id);
    const promised = await committedBytes(group.id);
    const free = GROUP_CAPACITY_BYTES - GROUP_UPLOAD_RESERVE_BYTES - sharedUsage - promised;
    if (free >= limitBytes) return group.id;
  }

  throw new QuotaError(
    'NO_GROUP_CAPACITY',
    'No storage group has room for another personal space. Add a group or lower the quota.',
  );
}

/**
 * Returns the user's space, creating it on first use.
 *
 * Only the quota row is created here — deliberately, because this is also
 * reached from the admin screen and from a plain quota read, and neither should
 * post to Telegram. The home folders are created by the guard, on a real
 * personal request; see `ensureHomeFolders`, and the note there about why they
 * have to exist as rows at all.
 */
export async function ensureUserSpace(username: string): Promise<UserSpace> {
  const existing = await getUserSpace(username);
  if (existing) return existing;

  if (!isUsableAsHomeSegment(username)) {
    throw new QuotaError(
      'USERNAME_UNUSABLE',
      'This account name cannot be used as a personal folder name.',
    );
  }

  const limitBytes = defaultLimitBytes();
  const groupId = await pickGroupForUser(limitBytes);
  const now = Date.now();

  await query(
    `INSERT INTO user_quotas (username, limit_bytes, group_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $4)
     ON CONFLICT (username) DO NOTHING`,
    [username, limitBytes, groupId, now]);

  // Two requests can race here; whoever lost the insert reads the winner's row
  // rather than assuming its own values were stored.
  const stored = await getUserSpace(username);
  if (!stored) throw new QuotaError('NO_GROUP_CAPACITY', 'Failed to create personal space.');
  logger.info('Personal space ready', { username, groupId: stored.groupId, limitBytes: stored.limitBytes });
  return stored;
}

export interface UserSpaceUsage extends UserSpace {
  usedBytes: number;
  trashBytes: number;
}

/**
 * Every provisioned personal space with what it holds — the admin overview.
 *
 * One aggregate over the owner index rather than a snapshot per user: the admin
 * user list would otherwise issue three queries for every row on the page.
 * Accounts that have never opened the section have no row here at all, which is
 * the honest answer — nothing has been committed for them yet.
 */
export async function listUserSpaces(): Promise<UserSpaceUsage[]> {
  await ensureDiskIndexSchema();
  const rows = await query<{
    username: string; group_id: string; limit_bytes: number; used: number; trashed: number;
  }>(`
    SELECT q.username, q.group_id, q.limit_bytes,
           COALESCE(SUM(CASE WHEN i.deleted_at IS NULL THEN COALESCE(i.size, 0) ELSE 0 END), 0) AS used,
           COALESCE(SUM(CASE WHEN i.deleted_at IS NOT NULL THEN COALESCE(i.size, 0) ELSE 0 END), 0) AS trashed
    FROM user_quotas q
    LEFT JOIN items i ON i.owner_username = q.username AND i.type = 'file'
    GROUP BY q.username, q.group_id, q.limit_bytes
    ORDER BY q.username
  `);
  return rows.map(row => ({
    username: row.username,
    groupId: row.group_id,
    limitBytes: Number(row.limit_bytes),
    usedBytes: Number(row.used),
    trashBytes: Number(row.trashed),
  }));
}

/** The limit an account would get if it had no row of its own. */
export function getDefaultQuotaBytes(): number {
  return defaultLimitBytes();
}

/** Forgets a user's space. Their files keep their owner and stay visible to the admin. */
export async function deleteUserSpace(username: string): Promise<void> {
  await ensureDiskIndexSchema();
  await query('DELETE FROM quota_reservations WHERE username = $1', [username]);
  await query('DELETE FROM user_quotas WHERE username = $1', [username]);
}

/**
 * Replaces one user's limit, creating their space if it does not exist yet.
 *
 * Provisioning here is intentional — an admin should be able to set a limit
 * before the user's first visit — but it commits group capacity, so the caller
 * has to have established that the account may actually use the section. See
 * the guard in the admin users route.
 */
export async function setUserQuotaLimit(username: string, limitBytes: number): Promise<void> {
  const space = await ensureUserSpace(username);
  const effective = limitBytes > 0 ? limitBytes : defaultLimitBytes();
  await query(
    'UPDATE user_quotas SET limit_bytes = $2, updated_at = $3 WHERE username = $1',
    [space.username, effective, Date.now()]);
}

async function usageBytes(username: string): Promise<{ usedBytes: number; trashBytes: number }> {
  const rows = await query<{ used: number; trashed: number }>(
    `
      SELECT
        COALESCE(SUM(CASE WHEN deleted_at IS NULL THEN COALESCE(size, 0) ELSE 0 END), 0) AS used,
        COALESCE(SUM(CASE WHEN deleted_at IS NOT NULL THEN COALESCE(size, 0) ELSE 0 END), 0) AS trashed
      FROM items
      WHERE owner_username = $1 AND type = 'file'
    `,
    [username]);
  return { usedBytes: Number(rows[0]?.used ?? 0), trashBytes: Number(rows[0]?.trashed ?? 0) };
}

async function reservedBytes(username: string, now = Date.now()): Promise<number> {
  const rows = await query<{ total: number }>(
    'SELECT COALESCE(SUM(bytes), 0) AS total FROM quota_reservations WHERE username = $1 AND expires_at > $2',
    [username, now]);
  return Number(rows[0]?.total ?? 0);
}

/**
 * Everything the quota UI needs, and what a rejection reports back.
 *
 * Deleted files are charged. The bytes are still in Telegram until the trash is
 * purged, so not charging them would show a user free space that does not exist
 * — and would let them park data in the trash indefinitely.
 */
export async function getQuotaSnapshot(username: string): Promise<QuotaSnapshot> {
  const space = await ensureUserSpace(username);
  const { usedBytes, trashBytes } = await usageBytes(username);
  const reserved = await reservedBytes(username);
  return {
    ...space,
    usedBytes,
    trashBytes,
    reservedBytes: reserved,
    availableBytes: Math.max(0, space.limitBytes - usedBytes - trashBytes - reserved),
  };
}

/**
 * Claims room for an upload, or throws QuotaError.
 *
 * Serialised on the user's own `user_quotas` row. Without that lock two uploads
 * started at the same moment each read a usage that does not yet include the
 * other, both pass, and together they overshoot the limit — the check has to
 * happen where only one of them can be inside it at a time.
 *
 * Calling it again for the same `uploadId` refreshes the deadline instead of
 * charging twice, which is what every chunk after the first does.
 */
export async function reserveQuota(username: string, uploadId: string, bytes: number): Promise<void> {
  await ensureDiskIndexSchema();
  // Housekeeping, not correctness: the arithmetic below already ignores anything
  // past its deadline, so this only keeps the table from accumulating rows for
  // uploads that were abandoned. Doing it here rather than on a schedule means
  // there is no worker to keep alive for it.
  await sweepExpiredReservations().catch(() => {});
  const space = await ensureUserSpace(username);
  const now = Date.now();
  const expiresAt = now + RESERVATION_TTL_MS;

  await withTransaction(async client => {
    await client.query('SELECT limit_bytes FROM user_quotas WHERE username = $1 FOR UPDATE', [username]);

    const existing = await client.query<{ bytes: number }>(
      'SELECT bytes FROM quota_reservations WHERE upload_id = $1 AND username = $2', [uploadId, username]);
    if (existing.rows[0]) {
      await client.query(
        'UPDATE quota_reservations SET expires_at = $2, bytes = $3 WHERE upload_id = $1',
        [uploadId, expiresAt, bytes]);
      return;
    }

    const charged = await client.query<{ used: number; trashed: number; reserved: number }>(
      `
        SELECT
          COALESCE((SELECT SUM(COALESCE(size, 0)) FROM items
                    WHERE owner_username = $1 AND type = 'file' AND deleted_at IS NULL), 0) AS used,
          COALESCE((SELECT SUM(COALESCE(size, 0)) FROM items
                    WHERE owner_username = $1 AND type = 'file' AND deleted_at IS NOT NULL), 0) AS trashed,
          COALESCE((SELECT SUM(bytes) FROM quota_reservations
                    WHERE username = $1 AND expires_at > $2), 0) AS reserved
      `,
      [username, now]);
    const row = charged.rows[0];
    const used = Number(row?.used ?? 0);
    const trashed = Number(row?.trashed ?? 0);
    const reserved = Number(row?.reserved ?? 0);
    const available = space.limitBytes - used - trashed - reserved;

    if (bytes > available) {
      throw new QuotaError('USER_QUOTA_EXCEEDED', 'Personal storage limit reached.', {
        ...space,
        usedBytes: used,
        trashBytes: trashed,
        reservedBytes: reserved,
        availableBytes: Math.max(0, available),
      });
    }

    await client.query(
      `INSERT INTO quota_reservations (upload_id, username, bytes, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [uploadId, username, bytes, now, expiresAt]);
  });
}

/** True when the reservation is still alive, which a resumed chunk checks. */
export async function hasLiveReservation(uploadId: string): Promise<boolean> {
  const rows = await query<{ upload_id: string }>(
    'SELECT upload_id FROM quota_reservations WHERE upload_id = $1 AND expires_at > $2',
    [uploadId, Date.now()]);
  return rows.length > 0;
}

/**
 * Drops a reservation using a caller's transaction.
 *
 * The finished file's row and the release of its reservation have to land
 * together: released first and the row lost, the bytes are never charged;
 * charged first and the release lost, they are charged twice.
 */
export async function releaseQuotaInTransaction(client: PoolClient, uploadId: string): Promise<void> {
  await client.query('DELETE FROM quota_reservations WHERE upload_id = $1', [uploadId]);
}

/** Drops a reservation on its own — for a cancelled or failed upload. */
export async function releaseQuota(uploadId: string): Promise<void> {
  await query('DELETE FROM quota_reservations WHERE upload_id = $1', [uploadId]);
}

/**
 * Drops a reservation only if it belongs to this user.
 *
 * An upload id is a client-chosen string, so a cancel request naming someone
 * else's upload must not be able to free their quota — or, worse, be the first
 * half of freeing it and then re-taking it.
 */
export async function releaseQuotaOwnedBy(username: string, uploadId: string): Promise<boolean> {
  const rows = await query<{ upload_id: string }>(
    'DELETE FROM quota_reservations WHERE upload_id = $1 AND username = $2 RETURNING upload_id',
    [uploadId, username]);
  return rows.length > 0;
}

/** Clears reservations nobody refreshed. Returns how many were dropped. */
export async function sweepExpiredReservations(): Promise<number> {
  await ensureDiskIndexSchema();
  const rows = await query<{ upload_id: string }>(
    'DELETE FROM quota_reservations WHERE expires_at <= $1 RETURNING upload_id', [Date.now()]);
  if (rows.length > 0) logger.info('Expired quota reservations cleared', { count: rows.length });
  return rows.length;
}
