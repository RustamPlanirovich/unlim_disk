import { NextResponse } from 'next/server';
import { logBackupEvent } from '@/lib/backupLogger';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import { randomUUID } from 'crypto';
import { getStateDb } from '@/lib/state/db';

export async function GET() {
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
      status: row.status,
      sourceGroupId: row.source_group_id,
      targetGroupIds: JSON.parse(row.target_group_ids as string),
      startedAt: row.started_at,
      total: row.total,
      copied: row.copied,
      skipped: row.skipped,
      failed: row.failed,
      lastProcessedIndex: row.last_processed_index,
      currentFile: row.current_file,
      nextAllowedAt: row.next_allowed_at,
      errors: JSON.parse(row.errors as string),
      skippedFiles: JSON.parse(row.skipped_files as string),
      failedFiles: JSON.parse(row.failed_files as string),
      targets: JSON.parse(row.targets as string),
    };

    const payload = { status: state.status };
    logBackupEvent('info', 'backup_status_checked', payload);
    insertBackupEvent({
      id: randomUUID(),
      groupId: (state.sourceGroupId as string) || 'backup',
      eventType: 'backup_status_checked',
      timestamp: Date.now(),
      payload,
    });
    return NextResponse.json(state);
  } catch {
    return NextResponse.json({ status: 'idle' });
  }
}
