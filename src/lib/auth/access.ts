import { getSessionData, hasLocalConfiguredTelegramSession } from './session';
import { getUserByUsername, isPathAllowed } from './userDb';
import { isSectionAllowed, type SectionId } from './sections';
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
  /** Raw `allowed_sections` column; interpret through auth/sections. */
  allowedSections: string;
}

const ADMIN_PROFILE: AccessProfile = {
  username: 'admin',
  role: 'admin',
  allowedPaths: '/',
  canShare: true,
  restrictFiles: false,
  restrictFolders: false,
  allowedSections: '',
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
      allowedSections: '-',
    };
  }

  return {
    username: user.username,
    role: user.role,
    allowedPaths: user.allowed_paths,
    canShare: user.can_share === 1,
    restrictFiles: user.restrict_files === 1,
    restrictFolders: user.restrict_folders === 1,
    allowedSections: user.allowed_sections,
  };
}

/**
 * Write gate for the endpoints that change the library itself — metadata,
 * categories, the broken-file flag. Reading a book is a user action; editing
 * the catalogue is not, and a section grant alone must not unlock it.
 */
export async function isAdminRequest(req: RequestLike): Promise<boolean> {
  const profile = await getAccessProfile(req);
  return profile?.role === 'admin';
}

/**
 * Section gate for the endpoints that back a tab. Admins are never restricted.
 * Pass several ids when one endpoint feeds more than one tab.
 */
export function canUseSection(profile: AccessProfile, ...sections: SectionId[]): boolean {
  if (profile.role === 'admin') return true;
  return sections.some(section => isSectionAllowed(section, profile.allowedSections));
}

/** Absolute path of an index item, including its own name. */
export function itemFullPath(item: DiskIndexItem): string {
  const name = item.type === 'folder' ? item.name : item.filename;
  return item.path === '/' ? `/${name}` : `${item.path}/${name}`;
}

export function canAccessItem(profile: AccessProfile, item: DiskIndexItem): boolean {
  if (profile.role === 'admin') return true;

  // A personal item is decided by ownership alone, and by nothing else.
  //
  // `allowed_paths` and the two restrict flags describe what a user may reach in
  // the *shared* drive: an admin who grants only `/Books` and ticks "hide files"
  // is talking about shared content, not about what the user put in their own
  // folder. Applying those rules to someone's own uploads would hand them a
  // personal space they cannot read.
  //
  // The comparison is exact, so a row with an owner nobody matches — a blank
  // string, an account since renamed — is reachable by the admin only.
  if (item.owner !== undefined) return item.owner === profile.username;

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

  const item = options.byAnyId ? await getFileByAnyId(groupId, id) : await getItemById(groupId, id);
  if (!item) return { ok: false, status: 404, error: 'Not found' };

  if (!canAccessItem(profile, item)) {
    // 404 rather than 403 so the response does not confirm that the id exists.
    return { ok: false, status: 404, error: 'Not found' };
  }

  return { ok: true, profile, item };
}
