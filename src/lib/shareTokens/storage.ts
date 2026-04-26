import crypto from 'crypto';
import { getStateDb } from '../state/db';

export interface ShareToken {
  token: string;
  folderPath: string;
  groupId: string;
  expiresAt: number;
  createdAt: number;
}

function rowToShareToken(row: {
  token: string;
  folder_path: string;
  group_id: string;
  expires_at: number;
  created_at: number;
}): ShareToken {
  return {
    token: row.token,
    folderPath: row.folder_path,
    groupId: row.group_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

export function createShareToken(folderPath: string, groupId: string, ttlMs: number): ShareToken {
  const database = getStateDb();
  const now = Date.now();
  const token: ShareToken = {
    token: crypto.randomBytes(24).toString('hex'),
    folderPath,
    groupId,
    expiresAt: now + ttlMs,
    createdAt: now,
  };

  const transaction = database.transaction((nextToken: ShareToken) => {
    database.prepare('DELETE FROM share_tokens WHERE expires_at <= ? OR revoked_at IS NOT NULL').run(Date.now());
    database.prepare(`
      INSERT INTO share_tokens (token, folder_path, group_id, expires_at, created_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, NULL)
    `).run(nextToken.token, nextToken.folderPath, nextToken.groupId, nextToken.expiresAt, nextToken.createdAt);
  });

  transaction(token);
  return token;
}

export function validateShareToken(token: string): ShareToken | null {
  const database = getStateDb();
  const row = database.prepare(`
    SELECT token, folder_path, group_id, expires_at, created_at
    FROM share_tokens
    WHERE token = ? AND revoked_at IS NULL AND expires_at > ?
  `).get(token, Date.now()) as {
    token: string;
    folder_path: string;
    group_id: string;
    expires_at: number;
    created_at: number;
  } | undefined;

  return row ? rowToShareToken(row) : null;
}

export function revokeShareToken(token: string): void {
  const database = getStateDb();
  database.prepare('UPDATE share_tokens SET revoked_at = ? WHERE token = ?').run(Date.now(), token);
}
