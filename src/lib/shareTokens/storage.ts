import crypto from 'crypto';
import { getStateDb } from '../state/db';
import { getUserByUsername, isBuiltInAdminUsername, isPathAllowed, isPathWithinGrant } from '../auth/userDb';
import { isPersonalPath, ownerFromPath } from '../userspace/paths';

export interface ShareToken {
  token: string;
  targetType: 'folder' | 'file';
  folderPath: string;
  fileId?: number;
  groupId: string;
  expiresAt: number;
  createdAt: number;
  createdBy: string;
}

function rowToShareToken(row: {
  token: string;
  target_type?: string;
  folder_path: string;
  file_id?: number | null;
  group_id: string;
  expires_at: number;
  created_at: number;
  created_by?: string;
}): ShareToken {
  const shareToken: ShareToken = {
    token: row.token,
    targetType: row.target_type === 'file' ? 'file' : 'folder',
    folderPath: row.folder_path,
    groupId: row.group_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    createdBy: row.created_by || 'admin',
  };
  if (typeof row.file_id === 'number') {
    shareToken.fileId = row.file_id;
  }
  return shareToken;
}

function createToken(targetType: 'folder' | 'file', folderPath: string, groupId: string, ttlMs: number, fileId?: number, createdBy = 'admin'): ShareToken {
  const database = getStateDb();
  const now = Date.now();
  const token: ShareToken = {
    token: crypto.randomBytes(24).toString('hex'),
    targetType,
    folderPath,
    groupId,
    expiresAt: now + ttlMs,
    createdAt: now,
    createdBy,
  };
  if (typeof fileId === 'number') {
    token.fileId = fileId;
  }

  const transaction = database.transaction((nextToken: ShareToken) => {
    database.prepare('DELETE FROM share_tokens WHERE expires_at <= ? OR revoked_at IS NOT NULL').run(Date.now());
    database.prepare(`
      INSERT INTO share_tokens (token, target_type, folder_path, file_id, group_id, expires_at, created_at, created_by, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(
      nextToken.token,
      nextToken.targetType,
      nextToken.folderPath,
      nextToken.fileId ?? null,
      nextToken.groupId,
      nextToken.expiresAt,
      nextToken.createdAt,
      nextToken.createdBy,
    );
  });

  transaction(token);
  return token;
}

export function createShareToken(folderPath: string, groupId: string, ttlMs: number, createdBy = 'admin'): ShareToken {
  return createToken('folder', folderPath, groupId, ttlMs, undefined, createdBy);
}

export function createFileShareToken(folderPath: string, fileId: number, groupId: string, ttlMs: number, createdBy = 'admin'): ShareToken {
  return createToken('file', folderPath, groupId, ttlMs, fileId, createdBy);
}

export function validateShareToken(token: string): ShareToken | null {
  const database = getStateDb();
  const row = database.prepare(`
    SELECT token, target_type, folder_path, file_id, group_id, expires_at, created_at, created_by
    FROM share_tokens
    WHERE token = ? AND revoked_at IS NULL AND expires_at > ?
  `).get(token, Date.now()) as {
    token: string;
    target_type: string;
    folder_path: string;
    file_id: number | null;
    group_id: string;
    expires_at: number;
    created_at: number;
    created_by?: string;
  } | undefined;

  if (!row) return null;

  const shareToken = rowToShareToken(row);

  return creatorMayStillShare(shareToken) ? shareToken : null;
}

/**
 * Re-checks, on every view, that whoever made the link could still make it now —
 * with the same rules the share routes apply when the link is created.
 *
 * Two of those rules used to differ here. The admin exemption matched only a
 * creator literally named "admin", while an admin signed in through
 * `ADMIN_USERNAME` records that name instead, so their links died on first use.
 * And a user's link into their own personal space was held to the shared-drive
 * restrictions that creation deliberately skips, so it died too.
 */
function creatorMayStillShare(shareToken: ShareToken): boolean {
  // The row first: a built-in admin has none, while an ordinary account that
  // happens to be called "admin" (registrable while ADMIN_USERNAME was something
  // else) does, and is judged by it like anyone else.
  const creator = getUserByUsername(shareToken.createdBy);
  if (!creator) return isBuiltInAdminUsername(shareToken.createdBy); // else: deleted
  if (creator.role === 'admin') return true;
  if (creator.can_share !== 1) return false;

  // A file token stores the file's folder, a folder token the folder itself;
  // either way this is where the content lives.
  if (ownerFromPath(shareToken.folderPath) === creator.username) return true;
  if (isPersonalPath(shareToken.folderPath)) return false;

  if (shareToken.targetType === 'file') {
    if (creator.restrict_files === 1) return false;
    return isPathAllowed(shareToken.folderPath, creator.allowed_paths);
  }
  // A folder link lists its files too, and must not reach above the grant.
  if (creator.restrict_folders === 1 || creator.restrict_files === 1) return false;
  return isPathWithinGrant(shareToken.folderPath, creator.allowed_paths);
}

export function revokeShareToken(token: string): void {
  const database = getStateDb();
  database.prepare('UPDATE share_tokens SET revoked_at = ? WHERE token = ?').run(Date.now(), token);
}
