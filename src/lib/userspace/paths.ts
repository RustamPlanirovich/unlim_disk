import { validateFolderName, validatePath, ValidationError } from '@/lib/core/validation';

/**
 * Where a user's personal files live.
 *
 * Personal storage is identified by `items.owner_username`, not by the path —
 * a move or a rename must not be able to change who owns a file. This prefix
 * exists for two lesser reasons: filenames stay unique within a path even when
 * two users pick the same one, and the admin gets an obvious place in the tree
 * where personal files are.
 *
 * It is therefore a reserved prefix. A group that already holds a real `/home`
 * folder would mix shared content into personal space, so the root is defined
 * once, here, and checked before the first personal space is provisioned.
 */
export const USER_HOME_ROOT = '/home';

/**
 * Whether the account name can be used as the single path segment of a home.
 *
 * Registration only checks that a username is at least three characters, so it
 * may contain a slash, a `..`, or a control character — none of which can be
 * interpolated into a path. The rules a folder name already has to satisfy are
 * exactly the rules needed here, so they are reused rather than restated.
 *
 * A user whose name fails this simply has no personal space until the name is
 * changed; nothing about their existing access changes.
 */
export function isUsableAsHomeSegment(username: string): boolean {
  try {
    return validateFolderName(username) === username;
  } catch {
    return false;
  }
}

/**
 * A path in canonical form, or null when it is not a valid path at all.
 *
 * The predicates below are gates, so malformed input has to resolve to "no"
 * rather than to an exception: a caller writing `if (isInsideHome(p, u))` would
 * otherwise get a thrown error where it expects a false, and the shape of the
 * failure would depend on whoever happened to wrap the call in a try.
 */
function normalizedOrNull(pathValue: string): string | null {
  try {
    return validatePath(pathValue);
  } catch {
    return null;
  }
}

/** The home path of a user, or a ValidationError if the name cannot form one. */
export function homePathFor(username: string): string {
  const segment = validateFolderName(username);
  if (segment !== username) {
    // Refuse a name that only becomes usable after trimming: the stored account
    // name and the path segment have to stay the same string, or the owner
    // column and the path would disagree about who this is.
    throw new ValidationError('Username cannot be used as a personal folder name');
  }
  return `${USER_HOME_ROOT}/${segment}`;
}

/**
 * Whether one path is at or below another.
 *
 * Deliberately one-directional, unlike `isPathAllowed` in auth/userDb: that one
 * also answers true when the *allowed* path sits below the tested path, so a
 * user granted `/home/ivan` passes the check on `/home` and on `/`. That is
 * what lets someone navigate down to a granted folder, and it is exactly why it
 * cannot be the gate for personal storage.
 *
 * The trailing slash matters: without it `/home/ivan2` would count as inside
 * `/home/ivan`.
 */
export function isInsidePath(pathValue: string, rootPath: string): boolean {
  const root = normalizedOrNull(rootPath);
  const target = normalizedOrNull(pathValue);
  if (root === null || target === null) return false;
  if (root === '/') return true;
  return target === root || target.startsWith(`${root}/`);
}

/** Whether a path is inside this user's home, the home itself included. */
export function isInsideHome(pathValue: string, username: string): boolean {
  try {
    return isInsidePath(pathValue, homePathFor(username));
  } catch {
    return false;
  }
}

/** Throws unless the path is inside the user's home. */
export function assertInsideHome(pathValue: string, username: string): void {
  if (!isInsideHome(pathValue, username)) {
    throw new ValidationError('Path is outside your personal folder');
  }
}

/**
 * The username whose home contains this path, or null for the shared space.
 *
 * Answers "whose is this?" from the path alone, which is what the admin drive
 * needs when it renders `/home/*`, and what a write guard needs to reject one
 * user writing into another's home. It is not a substitute for the owner
 * column: a path says where an item sits, the column says who owns it.
 */
export function ownerFromPath(pathValue: string): string | null {
  const target = normalizedOrNull(pathValue);
  if (target === null) return null;
  if (target === USER_HOME_ROOT || !target.startsWith(`${USER_HOME_ROOT}/`)) return null;

  const segment = target.slice(USER_HOME_ROOT.length + 1).split('/')[0];
  if (segment === undefined || segment === '') return null;
  if (!isUsableAsHomeSegment(segment)) return null;
  return segment;
}

/** Whether the path belongs to personal storage at all, whoever owns it. */
export function isPersonalPath(pathValue: string): boolean {
  const target = normalizedOrNull(pathValue);
  if (target === null) return false;
  return target === USER_HOME_ROOT || target.startsWith(`${USER_HOME_ROOT}/`);
}
