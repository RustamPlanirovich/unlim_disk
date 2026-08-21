import { NextResponse, type NextRequest } from 'next/server';
import { getAccessProfile } from '@/lib/auth/access';
import { resolveAllowedGroupIds } from '@/lib/auth/groupAccess';
import { getActiveGroupId, loadGroups } from '@/lib/groups/storage';
import { getGroupUsage } from '@/lib/groups/limits';
import { handleApiError } from '@/lib/api-error';
import type { GroupConfig } from '@/lib/groups/types';

/**
 * The disks the caller may switch between.
 *
 * `/api/groups` cannot answer this: it is admin-only in middleware and it is the
 * *configuration* of the disks — ids, roles, quotas, the add/remove form. A
 * plain user needs the far smaller "which of these may I open", so it lives
 * under `/api/my`, which is deliberately outside that admin gate.
 *
 * Admins get the configuration payload unchanged, usage included, because the
 * sidebar shows them capacity warnings. A user gets names and ids only.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const profile = await getAccessProfile(req);
    if (!profile) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    const { groups } = loadGroups();
    let activeGroupId = '';
    try {
      activeGroupId = getActiveGroupId();
    } catch {
      // An install without an active group still answers, with an empty list.
    }

    if (profile.role === 'admin') {
      const withUsage = await Promise.all(groups.map(async group => ({
        ...group,
        ...(await getGroupUsage(group.id)),
      })));
      return NextResponse.json({ groups: withUsage, activeGroupId });
    }

    const allowed = new Set(resolveAllowedGroupIds(profile.allowedGroups, activeGroupId));
    // Backup groups are a copy of another disk kept for recovery; browsing one
    // shows the same files twice under a name that means nothing to a user, so
    // they are never offered here even if a grant happens to name one.
    const visible: GroupConfig[] = groups
      .filter(group => group.role !== 'backup' && allowed.has(group.id))
      .map(group => ({ id: group.id, name: group.name, role: group.role }));

    return NextResponse.json({ groups: visible, activeGroupId });
  } catch (error) {
    return handleApiError(error, 'my/disks GET');
  }
}
