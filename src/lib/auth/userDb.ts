import { getStateDb } from '../state/db';
import { hashPassword } from './hash';

export interface UserRow {
  username: string;
  password_hash: string;
  role: 'admin' | 'user';
  allowed_paths: string;
  can_share: number;
  restrict_files: number;
  restrict_folders: number;
  /** Comma-separated section ids; blank means "not configured". See auth/sections. */
  allowed_sections: string;
  /** Comma-separated group ids; blank means "not configured". See auth/groupAccess. */
  allowed_groups: string;
}

export function getAllUsers(): Omit<UserRow, 'password_hash'>[] {
  const db = getStateDb();
  return db.prepare('SELECT username, role, allowed_paths, can_share, restrict_files, restrict_folders, allowed_sections, allowed_groups FROM app_users ORDER BY username').all() as any[];
}

export function getUserByUsername(username: string): UserRow | null {
  const db = getStateDb();
  return db.prepare('SELECT username, password_hash, role, allowed_paths, can_share, restrict_files, restrict_folders, allowed_sections, allowed_groups FROM app_users WHERE username = ?').get(username) as any || null;
}

/**
 * Names the server signs admin cookies for without an `app_users` row behind
 * them: the `ADMIN_USERNAME` login, and `admin`, which is what the Telegram
 * login and the local bypass call themselves.
 *
 * Any other admin is an account in `app_users`, and is an admin only for as
 * long as that row says so.
 */
export function isBuiltInAdminUsername(username: string): boolean {
  const configured = process.env['ADMIN_USERNAME'];
  return username === 'admin' || (configured !== undefined && configured !== '' && username === configured);
}

export function createUser(username: string, passwordPlain: string): void {
  const db = getStateDb();
  const password_hash = hashPassword(passwordPlain);
  db.prepare(`
    INSERT INTO app_users (username, password_hash, role, allowed_paths, can_share, restrict_files, restrict_folders)
    VALUES (?, ?, 'user', '', 1, 0, 0)
  `).run(username, password_hash);
}

/** Replaces the stored hash, e.g. to upgrade a legacy one after a successful login. */
export function updateUserPassword(username: string, passwordPlain: string): void {
  const db = getStateDb();
  db.prepare('UPDATE app_users SET password_hash = ? WHERE username = ?').run(hashPassword(passwordPlain), username);
}

/**
 * `allowedGroups` is deliberately the one field that keeps its stored value when
 * the caller leaves it out, rather than being reset like `allowedSections` is.
 * A save that omits it — an older client bundle, a script that predates the
 * column — would otherwise silently revoke every extra disk the admin had
 * granted, and the account would look fine right up until someone opened the
 * disk selector.
 */
export function updateUser(
  username: string,
  role: string,
  allowedPaths: string,
  canShare = 1,
  restrictFiles = 0,
  restrictFolders = 0,
  allowedSections = '',
  allowedGroups?: string,
): void {
  const db = getStateDb();
  const groups = allowedGroups ?? getUserByUsername(username)?.allowed_groups ?? '';
  db.prepare(`
    UPDATE app_users
    SET role = ?, allowed_paths = ?, can_share = ?, restrict_files = ?, restrict_folders = ?, allowed_sections = ?, allowed_groups = ?
    WHERE username = ?
  `).run(role, allowedPaths, canShare, restrictFiles, restrictFolders, allowedSections, groups, username);
}

export function deleteUser(username: string): void {
  const db = getStateDb();
  db.prepare('DELETE FROM app_users WHERE username = ?').run(username);
}

export function isPathAllowed(path: string, allowedPathsStr: string): boolean {
  // A blank list means "no restriction". That is what `createUser` stores by
  // default and what the admin form submits when the paths field is left empty.
  // This has to be checked before the split: the `includes('')` test below was
  // unreachable, because `filter(Boolean)` had already dropped the blank entry.
  // Such users therefore passed the check on '/' (which returns true further
  // down) but had every individual item rejected — an empty drive.
  if (!allowedPathsStr.trim()) return true;

  const allowedPaths = allowedPathsStr.split(',').map(p => p.trim()).filter(Boolean);
  if (allowedPaths.includes('/')) {
    return true;
  }

  const normalize = (p: string) => {
    const cleaned = p.replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
    return '/' + cleaned;
  };

  const normPath = normalize(path);
  if (normPath === '/') return true;

  for (const allowed of allowedPaths) {
    const normAllowed = normalize(allowed);
    if (normPath === normAllowed) return true;
    if (normPath.startsWith(normAllowed + '/')) return true;
    if (normAllowed.startsWith(normPath + '/')) return true;
  }

  return false;
}

/**
 * Whether `path` lies inside one of the granted paths — the one-directional half
 * of `isPathAllowed`.
 *
 * `isPathAllowed` also answers yes for every ancestor of a grant, and for `/`,
 * because a user has to be able to walk down to `/Books/Fiction` through `/` and
 * `/Books`. That is right for navigation and wrong for anything that hands out
 * a folder's whole content: a public link to `/Books`, or to `/`, made by an
 * account granted only `/Books/Fiction` would publish everything above the
 * grant. Sharing asks this question instead.
 */
export function isPathWithinGrant(path: string, allowedPathsStr: string): boolean {
  if (!allowedPathsStr.trim()) return true;

  const allowedPaths = allowedPathsStr.split(',').map(p => p.trim()).filter(Boolean);
  if (allowedPaths.includes('/')) return true;

  const normalize = (p: string) => '/' + p.replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
  const normPath = normalize(path);
  return allowedPaths.some(allowed => {
    const normAllowed = normalize(allowed);
    return normPath === normAllowed || normPath.startsWith(normAllowed + '/');
  });
}
