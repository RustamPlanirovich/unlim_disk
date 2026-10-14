import { NextResponse, type NextRequest } from 'next/server';
import { createLogger } from '@/lib/logger';
import { getStateDb } from '@/lib/state/db';
import { readState, claimBackupSlot } from '@/lib/backup/state';
import { normalizeGroupId, runBackup } from '@/lib/backup/runner';
import { handleApiError } from '@/lib/api-error';
import { requireAdmin } from '@/lib/auth/access';

const logger = createLogger('backup');

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json();
    const { sourceGroupId, targetGroupIds } = body as { sourceGroupId: string; targetGroupIds: string[] };

    if (!sourceGroupId || !targetGroupIds?.length) {
      return NextResponse.json({ error: 'sourceGroupId and targetGroupIds required' }, { status: 400 });
    }
    if (targetGroupIds.includes(sourceGroupId)) {
      return NextResponse.json({ error: 'Source and target must be different groups' }, { status: 400 });
    }

    const normSource = normalizeGroupId(sourceGroupId);
    const normTargets = targetGroupIds.map(normalizeGroupId);

    const existing = readState();

    if (existing && (existing.status === 'paused' || existing.status === 'interrupted')) {
      if (existing.sourceGroupId === normSource &&
          JSON.stringify([...existing.targetGroupIds].sort()) === JSON.stringify([...normTargets].sort())) {
        const resumed = getStateDb().transaction(() => {
          const row = getStateDb().prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string } | undefined;
          if (!row || (row.status !== 'paused' && row.status !== 'interrupted')) return false;
          getStateDb().prepare(`UPDATE backup_state SET status = 'running', next_allowed_at = NULL, updated_at = ? WHERE id = 1`).run(Date.now());
          return true;
        })();
        if (!resumed) {
          return NextResponse.json({ error: 'Backup already in progress' }, { status: 409 });
        }
        runBackup(normSource, normTargets, existing.lastProcessedIndex).catch(err => logger.error('runBackup failed', { message: err?.message }));
        return NextResponse.json({ ok: true, resumed: true });
      }
    }

    if (!claimBackupSlot(normSource, normTargets)) {
      return NextResponse.json({ error: 'Backup already in progress' }, { status: 409 });
    }

    runBackup(normSource, normTargets, 0).catch(err => logger.error('runBackup failed', { message: err?.message }));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return handleApiError(e, 'backup/start POST');
  }
}
