import { NextResponse, type NextRequest } from 'next/server';
import { getStateDb } from '@/lib/state/db';
import { requireAdmin } from '@/lib/auth/access';

export async function DELETE(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const db = getStateDb();
    const row = db.prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string } | undefined;
    if (row?.status === 'running') {
      return NextResponse.json({ error: 'Cannot reset while backup is running' }, { status: 409 });
    }
    db.prepare(`DELETE FROM backup_state WHERE id = 1`).run();
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Failed to reset backup state' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const row = getStateDb().prepare(`
      SELECT status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
             last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets
      FROM backup_state WHERE id = 1
    `).get() as Record<string, unknown> | undefined;

    if (!row) {
      return NextResponse.json({ status: 'idle' });
    }

    const state = {
      status: row['status'],
      sourceGroupId: row['source_group_id'],
      targetGroupIds: JSON.parse(row['target_group_ids'] as string),
      startedAt: row['started_at'],
      total: row['total'],
      copied: row['copied'],
      skipped: row['skipped'],
      failed: row['failed'],
      lastProcessedIndex: row['last_processed_index'],
      currentFile: row['current_file'],
      nextAllowedAt: row['next_allowed_at'],
      errors: JSON.parse(row['errors'] as string),
      skippedFiles: JSON.parse(row['skipped_files'] as string),
      failedFiles: JSON.parse(row['failed_files'] as string),
      targets: JSON.parse(row['targets'] as string),
    };

    return NextResponse.json(state);
  } catch {
    return NextResponse.json({ status: 'idle' });
  }
}
