import { NextResponse } from 'next/server';
import { canUseSection, getAccessProfile, type AccessProfile } from '@/lib/auth/access';
import { validatePath, ValidationError } from '@/lib/core/validation';
import { QuotaError, ensureUserSpace, type UserSpace } from './quota';
import { ensureHomeFolders } from './home';
import { homePathFor, isInsideHome } from './paths';

/**
 * The authorisation for one personal-storage request.
 *
 * Every `/api/my/*` route starts here, and none of them may look at a username,
 * a group id or a path that did not come out of this. The reason is the shape of
 * the rest of the app: the older write routes take ids and paths straight from
 * the request body and rely on middleware having established that the caller is
 * an admin. That is safe only while the caller is an admin, so personal writes
 * get their own resolution instead of being bolted onto those.
 */
export interface PersonalScope {
  /** Owner recorded on every row and message this request produces. */
  owner: string;
  /** The one group this user's files live in. Never taken from the request. */
  groupId: string;
  /** `/home/<owner>`. */
  homePath: string;
  limitBytes: number;
  profile: AccessProfile;
}

export type PersonalScopeResult =
  | { ok: true; scope: PersonalScope }
  | { ok: false; response: NextResponse };

/**
 * Resolves who is asking and what they own, or the response to send instead.
 *
 * An admin is refused rather than served. It would be easy to let them through
 * as "themselves", but then an admin session would silently create files owned
 * by an account named after them, inside a personal space with a quota — which
 * is not what the admin drive is for. Admins manage personal files through the
 * ordinary drive, where they see everything.
 */
export async function resolvePersonalScope(req: {
  url: string;
  cookies: { get(name: string): { value: string } | undefined };
}): Promise<PersonalScopeResult> {
  const profile = await getAccessProfile(req);
  if (!profile) {
    return { ok: false, response: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) };
  }

  if (profile.role === 'admin') {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Personal storage belongs to user accounts; use the drive instead.' },
        { status: 403 },
      ),
    };
  }

  // Granted, not assumed: the first use of a personal space commits a slice of a
  // group's capacity, so an account has to have been given the section.
  if (!canUseSection(profile, 'personal')) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Personal storage is not enabled for your account' }, { status: 403 }),
    };
  }

  try {
    const space: UserSpace = await ensureUserSpace(profile.username);
    // Done here rather than in `ensureUserSpace`: creating the folders posts
    // Telegram messages, and `ensureUserSpace` is also reached from the admin
    // screen and from a plain quota read, neither of which should talk to
    // Telegram. This runs on an actual personal request, where it belongs.
    await ensureHomeFolders(space.groupId, space.username);
    return {
      ok: true,
      scope: {
        owner: space.username,
        groupId: space.groupId,
        homePath: homePathFor(space.username),
        limitBytes: space.limitBytes,
        profile,
      },
    };
  } catch (error) {
    if (error instanceof QuotaError) {
      // 507 rather than 500: the request was valid and the server simply has no
      // room to give, which is a condition an admin fixes rather than a bug.
      const status = error.code === 'NO_GROUP_CAPACITY' ? 507 : 403;
      return { ok: false, response: NextResponse.json({ error: error.message, code: error.code }, { status }) };
    }
    if (error instanceof ValidationError) {
      return { ok: false, response: NextResponse.json({ error: error.message }, { status: 400 }) };
    }
    throw error;
  }
}

/**
 * Normalises a caller-supplied path and confirms it is inside the caller's home.
 *
 * An absent path means the home root itself, which is what an upload with no
 * folder chosen sends. Anything else is validated first and compared second, so
 * a `..` never reaches the comparison.
 */
export function resolvePersonalPath(scope: PersonalScope, rawPath: unknown): string {
  if (rawPath === undefined || rawPath === null || rawPath === '') return scope.homePath;

  if (typeof rawPath !== 'string') {
    throw new ValidationError('Path must be a string');
  }

  // A path that already names the home is used as given; a relative-looking one
  // is taken as relative to the home, so a client never has to know the prefix.
  const candidate = rawPath.startsWith('/')
    ? validatePath(rawPath)
    : validatePath(`${scope.homePath}/${rawPath}`);

  if (!isInsideHome(candidate, scope.owner)) {
    throw new ValidationError('Path is outside your personal folder');
  }
  return candidate;
}
