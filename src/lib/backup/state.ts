import { getStateDb } from '@/lib/state/db';

export interface SkippedFile {
  filename: string;
  path: string;
  reason: string;
}

export interface FailedFile {
  filename: string;
  path: string;
  reason: string;
}

export interface TargetProgress {
  groupId: string;
  copied: number;
  skipped: number;
  failed: number;
  status: 'pending' | 'running' | 'completed' | 'failed';
}

export interface BackupState {
  status: 'idle' | 'running' | 'paused' | 'interrupted' | 'completed' | 'failed';
  sourceGroupId: string;
  targetGroupIds: string[];
  startedAt: number;
  total: number;
  copied: number;
  skipped: number;
  failed: number;
  lastProcessedIndex: number;
  currentFile: string;
  nextAllowedAt?: number;
  errors: string[];
  skippedFiles: SkippedFile[];
  failedFiles: FailedFile[];
  targets: TargetProgress[];
}

export function readState(): BackupState | null {
  const row = getStateDb().prepare(`
    SELECT status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
           last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets
    FROM backup_state WHERE id = 1
  `).get() as Record<string, unknown> | undefined;
  if (!row) return null;
  const state: BackupState = {
    status: row['status'] as BackupState['status'],
    sourceGroupId: row['source_group_id'] as string,
    targetGroupIds: JSON.parse(row['target_group_ids'] as string),
    startedAt: row['started_at'] as number,
    total: row['total'] as number,
    copied: row['copied'] as number,
    skipped: row['skipped'] as number,
    failed: row['failed'] as number,
    lastProcessedIndex: row['last_processed_index'] as number,
    currentFile: row['current_file'] as string,
    errors: JSON.parse(row['errors'] as string),
    skippedFiles: JSON.parse(row['skipped_files'] as string),
    failedFiles: JSON.parse(row['failed_files'] as string),
    targets: JSON.parse(row['targets'] as string),
  };

  const nextAllowedAt = row['next_allowed_at'];
  if (typeof nextAllowedAt === 'number') {
    state.nextAllowedAt = nextAllowedAt;
  }

  return state;
}

export function writeState(state: BackupState) {
  getStateDb().prepare(`
    INSERT INTO backup_state (
      id, status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
      last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets, updated_at
    ) VALUES (
      1, @status, @sourceGroupId, @targetGroupIds, @startedAt, @total, @copied, @skipped, @failed,
      @lastProcessedIndex, @currentFile, @nextAllowedAt, @errors, @skippedFiles, @failedFiles, @targets, @updatedAt
    )
    ON CONFLICT(id) DO UPDATE SET
      status = CASE
        WHEN backup_state.status = 'paused' AND excluded.status = 'running' THEN backup_state.status
        ELSE excluded.status
      END,
      source_group_id = excluded.source_group_id,
      target_group_ids = excluded.target_group_ids,
      started_at = excluded.started_at,
      total = excluded.total,
      copied = excluded.copied,
      skipped = excluded.skipped,
      failed = excluded.failed,
      last_processed_index = excluded.last_processed_index,
      current_file = excluded.current_file,
      next_allowed_at = excluded.next_allowed_at,
      errors = excluded.errors,
      skipped_files = excluded.skipped_files,
      failed_files = excluded.failed_files,
      targets = excluded.targets,
      updated_at = excluded.updated_at
  `).run({
    status: state.status,
    sourceGroupId: state.sourceGroupId,
    targetGroupIds: JSON.stringify(state.targetGroupIds),
    startedAt: state.startedAt,
    total: state.total,
    copied: state.copied,
    skipped: state.skipped,
    failed: state.failed,
    lastProcessedIndex: state.lastProcessedIndex,
    currentFile: state.currentFile,
    nextAllowedAt: state.nextAllowedAt ?? null,
    errors: JSON.stringify(state.errors),
    skippedFiles: JSON.stringify(state.skippedFiles),
    failedFiles: JSON.stringify(state.failedFiles),
    targets: JSON.stringify(state.targets),
    updatedAt: Date.now(),
  });
}

export function isPaused(): boolean {
  const row = getStateDb().prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string } | undefined;
  return row?.status === 'paused';
}

export function claimBackupSlot(sourceGroupId: string, targetGroupIds: string[]): boolean {
  const db = getStateDb();
  return db.transaction(() => {
    const row = db.prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string } | undefined;
    if (row?.status === 'running') return false;
    const now = Date.now();
    db.prepare(`
      INSERT INTO backup_state (
        id, status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
        last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets, updated_at
      ) VALUES (1, 'running', ?, ?, ?, 0, 0, 0, 0, 0, '', NULL, '[]', '[]', '[]', '[]', ?)
      ON CONFLICT(id) DO UPDATE SET
        status = 'running',
        source_group_id = excluded.source_group_id,
        target_group_ids = excluded.target_group_ids,
        started_at = excluded.started_at,
        total = 0, copied = 0, skipped = 0, failed = 0,
        last_processed_index = 0, current_file = '', next_allowed_at = NULL,
        errors = '[]', skipped_files = '[]', failed_files = '[]', targets = '[]',
        updated_at = excluded.updated_at
        WHERE backup_state.status != 'running'
    `).run(sourceGroupId, JSON.stringify(targetGroupIds), now, now);
    const after = db.prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string };
    return after.status === 'running';
  })();
}
