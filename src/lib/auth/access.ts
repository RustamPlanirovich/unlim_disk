import { NextResponse } from 'next/server';
import { getSessionData, hasLocalConfiguredTelegramSession } from './session';
import { getUserByUsername, isBuiltInAdminUsername, isPathAllowed } from './userDb';
import { hasWebDAVSecret } from '../webdav/config';
import { isSectionAllowed, type SectionId } from './sections';
import { isGroupAllowed, resolveAllowedGroupIds } from './groupAccess';
import { getActiveGroupId, loadGroups } from '../groups/storage';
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
  /** Raw `allowed_groups` column; interpret through auth/groupAccess. */
  allowedGroups: string;
}

const ADMIN_PROFILE: AccessProfile = {
  username: 'admin',
  role: 'admin',
  allowedPaths: '/',
  canShare: true,
  restrictFiles: false,
  restrictFolders: false,
  allowedSections: '',
  allowedGroups: '',
};

type RequestLike = {
  url: string;
  cookies: { get(name: string): { value: string } | undefined };
  headers?: { get(name: string): string | null };
};

/**
 * Resolves the caller's permissions, or null when the request carries no valid
 * session at all.
 */
export async function getAccessProfile(req: RequestLike): Promise<AccessProfile | null> {
  if (hasLocalConfiguredTelegramSession(req.url)) {
    return ADMIN_PROFILE;
  }

  // The local WebDAV process, which middleware already lets through on the same
  // secret. It acts for the operator, so it is the admin here too — routes that
  // used to read "no session" as "admin" for its sake no longer have to.
  if (req.headers && hasWebDAVSecret(req.headers)) {
    return ADMIN_PROFILE;
  }

  const sessionData = await getSessionData(req.cookies.get('ud_session')?.value);
  if (!sessionData) return null;

  // The role in the cookie is what was true at sign-in, up to thirty days ago.
  // A built-in admin has no row to consult; anyone else is an admin only while
  // their row still says so, and is otherwise judged by that row below — so a
  // demoted or deleted admin loses the rights with the next request, not with
  // the cookie.
  if (sessionData.role === 'admin') {
    if (isBuiltInAdminUsername(sessionData.username)) {
      return { ...ADMIN_PROFILE, username: sessionData.username };
    }
    const adminRow = getUserByUsername(sessionData.username);
    if (adminRow?.role === 'admin') {
      return { ...ADMIN_PROFILE, username: adminRow.username };
    }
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
      allowedGroups: '-',
    };
  }

  // Promoted after signing in: the row is the authority either way.
  if (user.role === 'admin') {
    return { ...ADMIN_PROFILE, username: user.username };
  }

  return {
    username: user.username,
    role: user.role,
    allowedPaths: user.allowed_paths,
    canShare: user.can_share === 1,
    restrictFiles: user.restrict_files === 1,
    restrictFolders: user.restrict_folders === 1,
    allowedSections: user.allowed_sections,
    allowedGroups: user.allowed_groups,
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

export type ProfileGuard =
  | { ok: true; profile: AccessProfile }
  | { ok: false; response: NextResponse };

/** The caller's profile, or the 401 to send instead. */
export async function requireProfile(req: RequestLike): Promise<ProfileGuard> {
  const profile = await getAccessProfile(req);
  if (!profile) {
    return { ok: false, response: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) };
  }
  return { ok: true, profile };
}

/**
 * The admin's profile, or the 401/403 to send instead.
 *
 * Middleware already turns non-admins away from these routes, but it runs on
 * the Edge runtime and can only read the role off the cookie. This repeats the
 * check against the user table, so a route stays closed if the middleware list
 * misses it and to an admin demoted since they signed in.
 */
export async function requireAdmin(req: RequestLike): Promise<ProfileGuard> {
  const guard = await requireProfile(req);
  if (!guard.ok) return guard;
  if (guard.profile.role !== 'admin') {
    return { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  return guard;
}

/**
 * Section gate for the endpoints that back a tab. Admins are never restricted.
 * Pass several ids when one endpoint feeds more than one tab.
 */
export function canUseSection(profile: AccessProfile, ...sections: SectionId[]): boolean {
  if (profile.role === 'admin') return true;
  return sections.some(section => isSectionAllowed(section, profile.allowedSections));
}

/**
 * Disk gate for anything that reads or writes a specific group.
 *
 * Every group is its own namespace of paths and message ids, so `allowed_paths`
 * says nothing about a disk the admin never granted: before this, passing a
 * different `groupId` to a read endpoint was enough to list a second disk with
 * the primary disk's ACL applied to it.
 */
export function canUseGroup(profile: AccessProfile, groupId: string): boolean {
  if (profile.role === 'admin') return true;
  return isGroupAllowed(groupId, profile.allowedGroups, activeGroupIdOrEmpty());
}

function activeGroupIdOrEmpty(): string {
  try {
    return getActiveGroupId();
  } catch {
    // No active group configured.
    return '';
  }
}

/**
 * Which disk to read when the request does not name one.
 *
 * The active disk, for everyone who may open it. An account granted only a
 * secondary disk would otherwise get a refusal on its own first page load, for
 * a disk it never asked for — so it falls back to the first disk it does have.
 * Backup groups are skipped: they hold a copy of another disk.
 */
export function defaultGroupIdForGrant(allowedGroupsRaw: string | null | undefined): string {
  const activeGroupId = activeGroupIdOrEmpty();
  const allowed = resolveAllowedGroupIds(allowedGroupsRaw, activeGroupId);
  if (activeGroupId && allowed.includes(activeGroupId)) return activeGroupId;
  const fallback = loadGroups().groups.find(group => group.role !== 'backup' && allowed.includes(group.id));
  return fallback?.id ?? '';
}

export function defaultGroupIdFor(profile: AccessProfile): string {
  if (profile.role === 'admin') return activeGroupIdOrEmpty();
  return defaultGroupIdForGrant(profile.allowedGroups);
}

export interface BrowsableDisk {
  id: string;
  name: string;
}

/**
 * The disks this caller may browse, in the order the configuration lists them.
 *
 * Backup groups are excluded by default, for an admin too, and that is the whole
 * reason for the option. A backup holds a copy of another disk — it carries
 * forty thousand `books` rows of its own — so a library that counted it in would
 * show every book twice. A favourites list has the opposite problem: an admin
 * can star something while inspecting a backup, and dropping that disk from the
 * scope would quietly hide what they saved.
 *
 * A plain user never reaches a backup group either way; theirs are filtered by
 * the grant, and the grant never names one.
 */
export function browsableDisksFor(
  profile: AccessProfile,
  options: { includeBackup?: boolean } = {},
): BrowsableDisk[] {
  const groups = loadGroups().groups
    .filter(group => options.includeBackup === true || group.role !== 'backup');
  const visible = profile.role === 'admin'
    ? groups
    : (() => {
        const allowed = new Set(resolveAllowedGroupIds(profile.allowedGroups, activeGroupIdOrEmpty()));
        return groups.filter(group => allowed.has(group.id));
      })();
  return visible.map(group => ({ id: group.id, name: group.name }));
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

  // Checked before the row is even looked up: the answer must not depend on
  // whether the id exists on a disk the caller was never granted.
  if (!canUseGroup(profile, groupId)) return { ok: false, status: 404, error: 'Not found' };

  const item = options.byAnyId ? await getFileByAnyId(groupId, id) : await getItemById(groupId, id);
  if (!item) return { ok: false, status: 404, error: 'Not found' };

  if (!canAccessItem(profile, item)) {
    // 404 rather than 403 so the response does not confirm that the id exists.
    return { ok: false, status: 404, error: 'Not found' };
  }

  return { ok: true, profile, item };
}
