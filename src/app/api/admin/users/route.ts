import { NextRequest, NextResponse } from 'next/server';
import { getSessionData } from '@/lib/auth/session';
import { hasLocalConfiguredTelegramSession } from '@/lib/auth/session';
import { getAllUsers, updateUser, deleteUser } from '@/lib/auth/userDb';
import { serializeSections } from '@/lib/auth/sections';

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
    return NextResponse.json({ users });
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
    const { action, username, role, allowedPaths, canShare, restrictFiles, restrictFolders, allowedSections } = body;

    if (!username) {
      return NextResponse.json({ error: 'Username required' }, { status: 400 });
    }

    if (action === 'update') {
      if (role !== 'admin' && role !== 'user') {
        return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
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
        Array.isArray(allowedSections) ? serializeSections(allowedSections) : ''
      );
      return NextResponse.json({ ok: true });
    }

    if (action === 'delete') {
      deleteUser(username);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
