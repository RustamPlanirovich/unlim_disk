import { NextRequest, NextResponse } from 'next/server';
import { getSessionData } from '@/lib/auth/session';
import { hasLocalConfiguredTelegramSession } from '@/lib/auth/session';
import { getAllUsers, getUserByUsername, updateUser, deleteUser } from '@/lib/auth/userDb';
import { isSectionAllowed, serializeSections } from '@/lib/auth/sections';
import { serializeGroupIds } from '@/lib/auth/groupAccess';
import { loadGroups } from '@/lib/groups/storage';
import {
  deleteUserSpace, getDefaultQuotaBytes, listUserSpaces, setUserQuotaLimit,
} from '@/lib/userspace/quota';

export const dynamic = 'force-dynamic';

async function checkAdmin(req: NextRequest): Promise<boolean> {
  if (hasLocalConfiguredTelegramSession(req.url)) {
    return true;
  }
  const cookie = req.cookies.get('ud_session')?.value;
  const session = await getSessionData(cookie);
  return session?.role === 'admin';
}

export async function GET(req: NextRequest) {
  if (!(await checkAdmin(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const users = getAllUsers();
    // Joined here rather than in the users table: the accounts live in SQLite
    // and their storage in Postgres, and only accounts that have actually opened
    // the section have a row on the storage side.
    const spaces = await listUserSpaces();
    const byUsername = new Map(spaces.map(space => [space.username, space]));

    return NextResponse.json({
      users: users.map(user => {
        const space = byUsername.get(user.username);
        return {
          ...user,
          quota: space
            ? { limitBytes: space.limitBytes, usedBytes: space.usedBytes, trashBytes: space.trashBytes }
            : null,
        };
      }),
      defaultQuotaBytes: getDefaultQuotaBytes(),
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await checkAdmin(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const {
      action, username, role, allowedPaths, canShare, restrictFiles, restrictFolders, allowedSections,
      allowedGroups, quotaBytes,
    } = body;

    if (!username) {
      return NextResponse.json({ error: 'Username required' }, { status: 400 });
    }

    if (action === 'update') {
      if (role !== 'admin' && role !== 'user') {
        return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
      }
      // Everything is validated before anything is written.
      //
      // The quota check used to sit after `updateUser`, so a request it refused
      // had already applied the rest of the form — including the section list.
      // A rejected save could therefore strip an account of the very section the
      // rejection was complaining about, taking its owner's access to their own
      // files with it.
      const wantsQuota = typeof quotaBytes === 'number' && Number.isFinite(quotaBytes);
      if (wantsQuota) {
        // A limit may only be set for an account that has the section.
        // `setUserQuotaLimit` provisions the space if it does not exist yet,
        // which is deliberate — raising a limit before the user's first visit
        // should work — but provisioning commits a slice of a group's capacity,
        // and doing that for an account which cannot open the section reserves
        // storage nobody can use.
        const grantsPersonal = Array.isArray(allowedSections)
          ? allowedSections.includes('personal')
          : isSectionAllowed('personal', getUserByUsername(username)?.allowed_sections);
        if (!grantsPersonal) {
          return NextResponse.json(
            { error: 'Отметьте раздел «Мои файлы» для этого аккаунта, прежде чем задавать лимит' },
            { status: 400 },
          );
        }
      }

      // Only ids that name a configured disk are stored, so the column never
      // holds a group that was never set up — and a request naming one is
      // refused rather than half-applied, since silently dropping the id would
      // look like a successful save that granted nothing.
      let serializedGroups: string | undefined;
      if (Array.isArray(allowedGroups)) {
        const known = new Set(loadGroups().groups.map(group => group.id));
        const unknown = allowedGroups.map(String).filter(id => !known.has(id));
        if (unknown.length > 0) {
          return NextResponse.json({ error: `Неизвестные диски: ${unknown.join(', ')}` }, { status: 400 });
        }
        serializedGroups = serializeGroupIds(allowedGroups.map(String));
      }

      updateUser(
        username,
        role,
        allowedPaths || '',
        canShare === undefined ? 1 : (canShare ? 1 : 0),
        restrictFiles === undefined ? 0 : (restrictFiles ? 1 : 0),
        restrictFolders === undefined ? 0 : (restrictFolders ? 1 : 0),
        // Omitted entirely → keep the "not configured" blank so the user
        // follows the defaults; an array → store exactly what was ticked.
        Array.isArray(allowedSections) ? serializeSections(allowedSections) : '',
        // Omitted → left as stored, see updateUser.
        serializedGroups,
      );

      if (wantsQuota) {
        await setUserQuotaLimit(username, Math.max(0, Math.floor(quotaBytes)));
      }
      return NextResponse.json({ ok: true });
    }

    if (action === 'delete') {
      deleteUser(username);
      // The quota row goes with the account, so the group's committed capacity is
      // given back. The files themselves keep their owner and stay where they
      // are — the admin still sees them in the drive and can back them up before
      // deciding what to do with them.
      await deleteUserSpace(username);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
