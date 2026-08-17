import { getSessionData, hasLocalConfiguredTelegramSession } from './session';
import { getUserByUsername, isPathAllowed } from './userDb';
import { getFileByAnyId, getItemById } from '../diskIndex/db';
import type { DiskIndexItem } from '../diskIndex/types';

/**
 * Effective permissions for a request.
 *
 * Middleware only decides *whether* a caller is authenticated and whether the
 * route is admin-only. Everything below — which paths a plain user may touch,
 * whether files are hidden from them — has to be enforced by the route that
 * actually reads the data, because item ids are guessable.
 */
export interface AccessProfile {
  username: string;
  role: 'admin' | 'user';
  allowedPaths: string;
  canShare: boolean;
  restrictFiles: boolean;
  restrictFolders: boolean;
}

const ADMIN_PROFILE: AccessProfile = {
  username: 'admin',
  role: 'admin',
  allowedPaths: '/',
  canShare: true,
  restrictFiles: false,
  restrictFolders: false,
};

type RequestLike = { url: string; cookies: { get(name: string): { value: string } | undefined } };

/**
 * Resolves the caller's permissions, or null when the request carries no valid
 * session at all.
 */
export async function getAccessProfile(req: RequestLike): Promise<AccessProfile | null> {
  if (hasLocalConfiguredTelegramSession(req.url)) {
    return ADMIN_PROFILE;
  }

  const sessionData = await getSessionData(req.cookies.get('ud_session')?.value);
  if (!sessionData) return null;

  if (sessionData.role === 'admin') {
    return { ...ADMIN_PROFILE, username: sessionData.username };
  }

  const user = getUserByUsername(sessionData.username);
  if (!user) {
    // Session for a deleted account: authenticated, but sees nothing.
    return {
      username: sessionData.username,
      role: 'user',
      allowedPaths: '',
      canShare: false,
      restrictFiles: true,
      restrictFolders: true,
    };
  }

  return {
    username: user.username,
    role: user.role,
    allowedPaths: user.allowed_paths,
    canShare: user.can_share === 1,
    restrictFiles: user.restrict_files === 1,
    restrictFolders: user.restrict_folders === 1,
  };
}

/** Absolute path of an index item, including its own name. */
export function itemFullPath(item: DiskIndexItem): string {
  const name = item.type === 'folder' ? item.name : item.filename;
  return item.path === '/' ? `/${name}` : `${item.path}/${name}`;
}

export function canAccessItem(profile: AccessProfile, item: DiskIndexItem): boolean {
  if (profile.role === 'admin') return true;
  if (item.type === 'file' && profile.restrictFiles) return false;
  if (item.type === 'folder' && profile.restrictFolders) return false;
  return isPathAllowed(itemFullPath(item), profile.allowedPaths);
}

export type AccessCheck =
  | { ok: true; profile: AccessProfile; item: DiskIndexItem }
  | { ok: false; status: 401 | 403 | 404; error: string };

/**
 * Full check for "may this caller touch the item behind this id?".
 *
 * `byAnyId` also resolves chunk message ids back to their parent file, which is
 * what /api/stream and /api/read-text receive.
 */
export async function checkItemAccess(
  req: RequestLike,
  groupId: string,
  id: number,
  options: { byAnyId?: boolean } = {}
): Promise<AccessCheck> {
  const profile = await getAccessProfile(req);
  if (!profile) return { ok: false, status: 401, error: 'Not authenticated' };

  const item = options.byAnyId ? getFileByAnyId(groupId, id) : getItemById(groupId, id);
  if (!item) return { ok: false, status: 404, error: 'Not found' };

  if (!canAccessItem(profile, item)) {
    // 404 rather than 403 so the response does not confirm that the id exists.
    return { ok: false, status: 404, error: 'Not found' };
  }

  return { ok: true, profile, item };
}
