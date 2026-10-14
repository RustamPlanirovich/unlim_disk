import { NextResponse, type NextRequest } from 'next/server';
import { createLogger } from '@/lib/logger';
import { readState, claimBackupSlot, resumeBackupSlot } from '@/lib/backup/state';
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
        // A fresh run id, so the runner that was paused — possibly still inside
        // its last Telegram call — finds the row taken and leaves; the new one
        // waits for that before it starts (see runBackup).
        const runId = resumeBackupSlot();
        if (runId === null) {
          return NextResponse.json({ error: 'Backup already in progress' }, { status: 409 });
        }
        runBackup(normSource, normTargets, runId, true).catch((err: unknown) =>
          logger.error('runBackup failed', { message: err instanceof Error ? err.message : String(err) }));
        return NextResponse.json({ ok: true, resumed: true });
      }
    }

    const runId = claimBackupSlot(normSource, normTargets);
    if (runId === null) {
      return NextResponse.json({ error: 'Backup already in progress' }, { status: 409 });
    }

    runBackup(normSource, normTargets, runId, false).catch((err: unknown) =>
      logger.error('runBackup failed', { message: err instanceof Error ? err.message : String(err) }));
    return NextResponse.json({ ok: true });
  } catch (e) {
    return handleApiError(e, 'backup/start POST');
  }
}
