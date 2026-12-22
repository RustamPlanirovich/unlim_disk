import { randomUUID } from 'crypto';
import { getStateDb } from '@/lib/state/db';
import { processSingleton } from '@/lib/core/processSingleton';

/**
 * One entry of the run report.
 *
 * `sourceId` and `targetGroupId` say which copy the entry is about. They are
 * what lets a resumed pass replace an entry instead of adding a second one for
 * the same file — the counters are recomputed per pass, and lists that only
 * ever grew stopped matching them. Optional because older rows lack them.
 */
export interface SkippedFile {
  filename: string;
  path: string;
  reason: string;
  sourceId?: number;
  targetGroupId?: string;
}

export interface FailedFile {
  filename: string;
  path: string;
  reason: string;
  sourceId?: number;
  targetGroupId?: string;
}

/**
 * Progress against one target. Every counter is in source files for this
 * target, so copied + skipped + failed never exceeds the run's `total`.
 */
export interface TargetProgress {
  groupId: string;
  copied: number;
  skipped: number;
  failed: number;
  status: 'pending' | 'running' | 'completed' | 'failed';
}

/**
 * The persisted run. `copied`, `skipped` and `failed` are the sums over
 * `targets`, i.e. they count (file, target) pairs, while `total` counts source
 * files — progress is `(copied + skipped + failed) / (total × targets)`.
 */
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
  /** The run this state belongs to; see claimBackupSlot. */
  runId?: string;
  /** When the row was last written, heartbeats included. Read-only: writeState sets its own. */
  updatedAt?: number;
}

export function readState(): BackupState | null {
  const row = getStateDb().prepare(`
    SELECT status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
           last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets, run_id, updated_at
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
  const runId = row['run_id'];
  if (typeof runId === 'string') {
    state.runId = runId;
  }
  const updatedAt = row['updated_at'];
  if (typeof updatedAt === 'number') {
    state.updatedAt = updatedAt;
  }

  return state;
}

// The three report lists below are display-only — the copied/skipped/failed
// counters carry the real totals — and writeState runs on every heartbeat, i.e.
// once per ten files. Uncapped, one large run grew failedFiles to 38k entries,
// so each heartbeat re-serialized a 9 MB JSON blob into SQLite and the
// file-list modal tried to render all of it. Keep the most recent entries and
// trim the caller's arrays too, so the run's memory stays bounded as well.
const MAX_REPORTED_ENTRIES = 500;

function capReport<T>(entries: T[]): T[] {
  return entries.length > MAX_REPORTED_ENTRIES ? entries.slice(-MAX_REPORTED_ENTRIES) : entries;
}

/**
 * Persists the run's state — if, and only if, the row still belongs to this
 * run. Returns whether it did.
 *
 * Unconditional writes are how a run that had been paused and resumed ended up
 * with two runners: the old one, still inside a forward that takes minutes,
 * came back and overwrote the new one's counters and status with its own. An
 * UPDATE keyed on `run_id` makes the old runner's writes land nowhere, and the
 * false it gets back is its cue to stop. It never inserts: the row is created
 * by claimBackupSlot, and a row someone reset must stay reset.
 *
 * A pause still wins over a runner writing 'running' — the runner learns of the
 * pause at its next check, and must not undo it in the meantime.
 */
export function writeState(state: BackupState): boolean {
  invalidatePausedCache();
  state.errors = capReport(state.errors);
  state.skippedFiles = capReport(state.skippedFiles);
  state.failedFiles = capReport(state.failedFiles);
  const result = getStateDb().prepare(`
    UPDATE backup_state SET
      status = CASE WHEN status = 'paused' AND @status = 'running' THEN status ELSE @status END,
      source_group_id = @sourceGroupId,
      target_group_ids = @targetGroupIds,
      started_at = @startedAt,
      total = @total,
      copied = @copied,
      skipped = @skipped,
      failed = @failed,
      last_processed_index = @lastProcessedIndex,
      current_file = @currentFile,
      next_allowed_at = @nextAllowedAt,
      errors = @errors,
      skipped_files = @skippedFiles,
      failed_files = @failedFiles,
      targets = @targets,
      updated_at = @updatedAt
    WHERE id = 1 AND run_id IS @runId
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
    runId: state.runId ?? null,
  });
  return result.changes > 0;
}

/** The flood-wait countdown, set by the transfer without rewriting the rest. */
export function setNextAllowedAt(runId: string, nextAllowedAt: number): void {
  getStateDb()
    .prepare(`UPDATE backup_state SET next_allowed_at = ? WHERE id = 1 AND run_id = ?`)
    .run(nextAllowedAt, runId);
}

/**
 * How often a running backup proves it is alive, and how long without that
 * proof before its slot is up for grabs.
 *
 * The window used to be thirty minutes measured from the last writeState, which
 * a healthy run can easily go without — one large transfer, one long
 * flood-wait — so a second runner could start next to it; and a run that really
 * had died blocked new ones for half an hour. The heartbeat is now a timer
 * (startBackupHeartbeat) that ticks while the process lives, whatever the run
 * is waiting on, so the window measures the process and can be short.
 */
export const BACKUP_HEARTBEAT_INTERVAL_MS = 60_000;
const STALE_RUNNING_MS = 5 * BACKUP_HEARTBEAT_INTERVAL_MS;

/**
 * Starts the heartbeat of one run; call the returned function to stop it.
 * Only the run that owns the row bumps it, so a superseded runner still
 * finishing a transfer cannot keep somebody else's run looking alive.
 */
export function startBackupHeartbeat(runId: string): () => void {
  const beat = () => {
    try {
      getStateDb()
        .prepare(`UPDATE backup_state SET updated_at = ? WHERE id = 1 AND run_id = ? AND status = 'running'`)
        .run(Date.now(), runId);
    } catch {
      // A missed beat is retried on the next tick; the window allows several.
    }
  };
  const timer = setInterval(beat, BACKUP_HEARTBEAT_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export type RunStopReason = 'paused' | 'superseded';

/**
 * The status and owner of the row, re-read at most every half second.
 *
 * Checked before every file, every target and every Telegram call, so it has to
 * be cheap. Process-wide (see processSingleton): writeState and the pause route
 * invalidate it, and a copy of this module per chunk would leave the runner
 * reading a stale one for its whole TTL.
 */
const RUN_CONTROL_CACHE_TTL_MS = 500;
const runControlCache = processSingleton('backupRunControlCache', () => ({
  row: null as { status: string; runId: string | null } | null,
  loaded: false,
  at: 0,
}));

function readRunControl(): { status: string; runId: string | null } | null {
  const now = Date.now();
  if (runControlCache.loaded && now - runControlCache.at < RUN_CONTROL_CACHE_TTL_MS) {
    return runControlCache.row;
  }
  const row = getStateDb().prepare(`SELECT status, run_id FROM backup_state WHERE id = 1`).get() as
    { status: string; run_id: string | null } | undefined;
  runControlCache.row = row ? { status: row.status, runId: row.run_id } : null;
  runControlCache.loaded = true;
  runControlCache.at = now;
  return runControlCache.row;
}

/**
 * Why this run has to stop, or null to carry on.
 *
 * 'superseded' covers everything that means the row is no longer this run's:
 * a resume or a new start issued a fresh run id, or the row was reset. The run
 * must then leave without writing anything — someone else owns the report now.
 */
export function getRunStopReason(runId: string): RunStopReason | null {
  const row = readRunControl();
  if (row?.runId !== runId) return 'superseded';
  if (row.status === 'paused') return 'paused';
  if (row.status !== 'running') return 'superseded';
  return null;
}

/** What the transfer code needs to know about the run it works for. */
export interface BackupRunControl {
  readonly runId: string;
  /** Paused, or no longer the run the state belongs to: stop at the next safe point. */
  shouldStop(): boolean;
  stopReason(): RunStopReason | null;
}

export function backupRunControl(runId: string): BackupRunControl {
  return {
    runId,
    shouldStop: () => getRunStopReason(runId) !== null,
    stopReason: () => getRunStopReason(runId),
  };
}

export function invalidatePausedCache(): void {
  runControlCache.loaded = false;
  runControlCache.at = 0;
}

/**
 * Called once at server start. Backups run only inside the server process, so
 * at boot nothing can be running yet: a 'running' row belongs to a process that
 * died. It used to stay 'running' — not resumable, since resume takes 'paused'
 * or 'interrupted', and blocking every new backup until the stale window ran out.
 */
export function markOrphanedBackupInterrupted(): boolean {
  const result = getStateDb()
    .prepare(`UPDATE backup_state SET status = 'interrupted', updated_at = ? WHERE id = 1 AND status = 'running'`)
    .run(Date.now());
  invalidatePausedCache();
  return result.changes > 0;
}

/**
 * Takes the backup slot for a new run and returns its run id, or null when a
 * live run holds it.
 *
 * The run id is what the runner checks wherever it checks for a pause: the
 * moment it differs from its own, the row is someone else's and the runner
 * exits. A running row whose heartbeat is older than STALE_RUNNING_MS belongs
 * to a process that died and does not block.
 */
export function claimBackupSlot(sourceGroupId: string, targetGroupIds: string[]): string | null {
  const db = getStateDb();
  return db.transaction((): string | null => {
    const row = db.prepare(`SELECT status, updated_at FROM backup_state WHERE id = 1`).get() as { status: string; updated_at: number } | undefined;
    const now = Date.now();
    const isStaleRunning = row?.status === 'running'
      && typeof row.updated_at === 'number'
      && now - row.updated_at > STALE_RUNNING_MS;
    if (row?.status === 'running' && !isStaleRunning) return null;
    const runId = randomUUID();
    db.prepare(`
      INSERT INTO backup_state (
        id, status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
        last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets, updated_at, run_id
      ) VALUES (1, 'running', ?, ?, ?, 0, 0, 0, 0, 0, '', NULL, '[]', '[]', '[]', '[]', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = 'running',
        source_group_id = excluded.source_group_id,
        target_group_ids = excluded.target_group_ids,
        started_at = excluded.started_at,
        total = 0, copied = 0, skipped = 0, failed = 0,
        last_processed_index = 0, current_file = '', next_allowed_at = NULL,
        errors = '[]', skipped_files = '[]', failed_files = '[]', targets = '[]',
        updated_at = excluded.updated_at,
        run_id = excluded.run_id
    `).run(sourceGroupId, JSON.stringify(targetGroupIds), now, now, runId);
    invalidatePausedCache();
    return runId;
  })();
}

/**
 * Resumes a paused or interrupted run under a fresh run id, or returns null if
 * there is nothing to resume.
 *
 * Fresh, not the old one: the runner that was paused may still be inside its
 * last Telegram call, and it must find on its return that the row is no longer
 * its own — not carry on next to the runner this starts.
 */
export function resumeBackupSlot(): string | null {
  const db = getStateDb();
  return db.transaction((): string | null => {
    const runId = randomUUID();
    const result = db.prepare(`
      UPDATE backup_state
      SET status = 'running', next_allowed_at = NULL, updated_at = ?, run_id = ?
      WHERE id = 1 AND status IN ('paused', 'interrupted')
    `).run(Date.now(), runId);
    invalidatePausedCache();
    return result.changes > 0 ? runId : null;
  })();
}
