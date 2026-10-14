import { NextResponse, type NextRequest } from 'next/server';
import { logBackupEvent } from '@/lib/backupLogger';
import { notifyBackupEvent } from '@/lib/backupNotifications';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import { randomUUID } from 'crypto';
import { getStateDb } from '@/lib/state/db';
import { invalidatePausedCache } from '@/lib/backup/state';
import { handleApiError } from '@/lib/api-error';
import { requireAdmin } from '@/lib/auth/access';

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const db = getStateDb();
    const changed = db.transaction(() => {
      const row = db.prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string } | undefined;
      if (!row) return false;
      if (row.status !== 'running') return false;
      db.prepare(`UPDATE backup_state SET status = 'paused', updated_at = ? WHERE id = 1`).run(Date.now());
      return true;
    })();

    if (!changed) {
      return NextResponse.json({ error: 'No running backup to pause' }, { status: 400 });
    }

    invalidatePausedCache();

    const payload = { status: 'paused' };
    logBackupEvent('warn', 'backup_paused', payload);
    insertBackupEvent({
      id: randomUUID(),
      groupId: 'backup',
      eventType: 'backup_paused',
      timestamp: Date.now(),
      payload,
    });
    notifyBackupEvent('paused', { status: 'paused' }).catch(() => {});
    return NextResponse.json({ ok: true });
  } catch (e) {
    return handleApiError(e, 'backup/pause POST');
  }
}
