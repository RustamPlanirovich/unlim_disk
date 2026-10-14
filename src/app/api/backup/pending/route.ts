import { NextRequest, NextResponse } from 'next/server';
import { countBackupCandidates } from '@/lib/diskIndex/db';
import { loadGroups } from '@/lib/groups/storage';
import { normalizeGroupId } from '@/lib/backup/runner';
import { createLogger } from '@/lib/logger';
import { requireAdmin } from '@/lib/auth/access';

const logger = createLogger('backup-pending');

/**
 * How much of a disk is not on its backup disk yet.
 *
 * The drive used to answer this from the last run's own counters, which meant
 * believing whatever that run believed: one that skipped 37449 files because
 * the index claimed they were already copied reported nothing outstanding, and
 * the same run then dropped 37157 of those rows as pointing at messages that do
 * not exist. Counting the gap in the index directly cannot be talked into that.
 *
 * Admin-only through the middleware gate on `/api/backup`.
 */

// Two anti-joins over tens of thousands of rows, on a screen that reloads on
// every folder change. The count only moves when a backup runs or files are
// uploaded, so a minute of staleness costs nothing; the client also re-asks
// whenever the backup status changes, which is what makes a finished run show
// up promptly rather than a minute late.
const CACHE_TTL_MS = 60_000;

interface PendingCount { files: number; bytes: number }

const cache = new Map<string, { at: number; value: PendingCount }>();

export async function GET(request: NextRequest) {
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  try {
    const requested = request.nextUrl.searchParams.get('groupId');
    const groups = loadGroups().groups;
    const source = requested
      ? groups.find(group => normalizeGroupId(group.id) === normalizeGroupId(requested))
      : groups.find(group => group.role === 'active');

    if (!source) {
      return NextResponse.json({ error: 'Unknown group' }, { status: 404 });
    }

    // A backup disk is the destination, not something with a backlog of its
    // own: measuring it against a second backup disk answers a question nobody
    // asked and would put a warning on the drive for files that are exactly
    // where they belong.
    const targetGroupIds = source.role === 'backup'
      ? []
      : groups
        .filter(group => group.role === 'backup' && group.id !== source.id)
        .map(group => normalizeGroupId(group.id));

    const key = `${normalizeGroupId(source.id)}=>${targetGroupIds.join(',')}`;
    const hit = cache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return NextResponse.json({ ...hit.value, groupId: source.id, targetGroupIds, cached: true });
    }

    const value = await countBackupCandidates(normalizeGroupId(source.id), targetGroupIds);
    cache.set(key, { at: now, value });

    return NextResponse.json({ ...value, groupId: source.id, targetGroupIds, cached: false });
  } catch (error) {
    logger.error('Failed to count pending backup files', {
      message: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: 'Failed to count pending backup files' }, { status: 500 });
  }
}
