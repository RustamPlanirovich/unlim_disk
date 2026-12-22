import { processSingleton } from '@/lib/core/processSingleton';
import { createLogger } from '@/lib/logger';
import { countBackupCandidates, countLiveFiles } from '@/lib/diskIndex/db';
import { getRebuildCheckpoint } from '@/lib/diskIndex/rebuildStatus';
import { loadGroups } from '@/lib/groups/storage';
import { getSessionPool } from '@/lib/telegram/pool';
import { getLastCompletedBackup } from './eventsDb';
import { normalizeGroupId } from './runner';
import { startBackup } from './start';
import { readState, type BackupState } from './state';

const logger = createLogger('auto-backup');

const DEFAULT_FILE_COUNT = 7950;
const CHECK_INTERVAL_MS = 60_000;
/** After a failure the same attempt would most likely fail again at once. */
const RETRY_AFTER_FAILURE_MS = 6 * 60 * 60_000;
/** A lost connection or a restarted server is usually back much sooner. */
const RETRY_AFTER_INTERRUPTION_MS = 15 * 60_000;
/** A target may lose this share of its files to manual clean-up before its index is distrusted. */
const TOLERATED_LOSS = 0.01;

/** How many files without a copy start a backup; null when automatic backups are off. */
export function getAutoBackupFileCount(): number | null {
  const raw = process.env['BACKUP_AUTO_FILE_COUNT'];
  if (raw === undefined || raw.trim() === '') return DEFAULT_FILE_COUNT;
  const value = Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_FILE_COUNT;
  return value > 0 ? Math.floor(value) : null;
}

/**
 * The backup groups this group is copied to: where its last finished backup
 * went, or the only backup group there is. Empty when the choice is not ours to
 * make — with several backup groups, each may belong to another disk, and
 * measuring a disk against all of them calls every one of its files uncopied.
 */
export function getBackupTargets(sourceGroupId: string): string[] {
  const backupIds = loadGroups().groups
    .filter(group => group.role === 'backup')
    .map(group => normalizeGroupId(group.id));
  const previous = (getLastCompletedBackup(sourceGroupId)?.targetGroupIds ?? [])
    .map(normalizeGroupId)
    .filter(id => backupIds.includes(id));
  if (previous.length > 0) return previous;
  return backupIds.length === 1 ? backupIds : [];
}

/**
 * Why the index of a target cannot be trusted to say what is missing, or null.
 *
 * What is missing is read from the index, so an index that lost rows makes files
 * that are safely in the group look uncopied. A person starting a backup may
 * notice; an automatic one would quietly send all of them a second time.
 */
export async function getTargetIndexProblem(sourceGroupId: string, targetGroupIds: string[]): Promise<string | null> {
  const rebuilding = getRebuildCheckpoint()?.groupId;
  if (rebuilding !== undefined && [sourceGroupId, ...targetGroupIds].includes(normalizeGroupId(rebuilding))) {
    return 'an index rebuild has not finished';
  }

  const last = getLastCompletedBackup(sourceGroupId);
  if (last === null) return null;
  const expected = (last.copied + last.skipped) / last.targetGroupIds.length;
  for (const id of targetGroupIds) {
    if (!last.targetGroupIds.includes(id)) continue;
    if (await countLiveFiles(id) < expected * (1 - TOLERATED_LOSS)) {
      return 'the index of the backup group holds fewer files than its last backup left there';
    }
  }
  return null;
}

export interface DueBackup {
  sourceGroupId: string;
  targetGroupIds: string[];
}

/** How long a run that ended badly keeps its own disk from being tried again. */
function isWaitingToRetry(state: BackupState | null, sourceGroupId: string, now: number): boolean {
  if (state === null || state.sourceGroupId !== sourceGroupId) return false;
  const endedBadly = state.status === 'failed' || (state.status === 'completed' && state.failed > 0);
  return endedBadly && now - (state.updatedAt ?? 0) < RETRY_AFTER_FAILURE_MS;
}

/** The first group, the active one before the others, with too many files without a copy. */
export async function findDueBackup(limit: number, state: BackupState | null, now = Date.now()): Promise<DueBackup | null> {
  // loadGroups lists the active group first.
  for (const group of loadGroups().groups) {
    if (group.role === 'backup') continue;
    const sourceGroupId = normalizeGroupId(group.id);
    if (isWaitingToRetry(state, sourceGroupId, now)) continue;

    const targetGroupIds = getBackupTargets(sourceGroupId);
    if (targetGroupIds.length === 0) continue;

    const { files } = await countBackupCandidates(sourceGroupId, targetGroupIds);
    if (files < limit) continue;

    const problem = await getTargetIndexProblem(sourceGroupId, targetGroupIds);
    if (problem !== null) {
      warnOnce(`Automatic backup held back: ${problem}`, { sourceGroupId, targetGroupIds, files });
      continue;
    }
    return { sourceGroupId, targetGroupIds };
  }
  return null;
}

/** An interrupted run whose groups still have the roles it was started with. */
function getInterruptedRun(state: BackupState | null): BackupState | null {
  if (state?.status !== 'interrupted') return null;
  const roles = new Map(loadGroups().groups.map(group => [normalizeGroupId(group.id), group.role]));
  const isSource = roles.has(state.sourceGroupId) && roles.get(state.sourceGroupId) !== 'backup';
  return isSource && state.targetGroupIds.every(id => roles.get(id) === 'backup') ? state : null;
}

// Next runs `register` once per copy of the instrumentation bundle, and there are
// two in the standalone server; one timer serves both.
const auto = processSingleton('autoBackup', () => ({ started: false, checking: false, lastWarning: '' }));

/** The check runs every minute; a standing problem is worth one line, not one a minute. */
function warnOnce(message: string, details: Record<string, unknown>): void {
  if (message === auto.lastWarning) return;
  auto.lastWarning = message;
  logger.warn(message, details);
}

// A pause is the user's decision, so only the user ends it.
const isTaken = (state: BackupState | null) => state?.status === 'running' || state?.status === 'paused';

export async function checkAutoBackup(): Promise<void> {
  const limit = getAutoBackupFileCount();
  if (limit === null || auto.checking) return;
  auto.checking = true;
  try {
    const state = readState();
    if (isTaken(state)) return;

    // What an interrupted run left behind may be well under the limit, so it is
    // finished on its own account rather than when the next one falls due.
    const interrupted = getInterruptedRun(state);
    if (interrupted !== null && Date.now() - (interrupted.updatedAt ?? 0) < RETRY_AFTER_INTERRUPTION_MS) return;
    const canContinue = interrupted !== null
      && (await getTargetIndexProblem(interrupted.sourceGroupId, interrupted.targetGroupIds)) === null;

    const next = canContinue ? interrupted : await findDueBackup(limit, state);
    if (next === null) return;

    // After a restart nobody may have opened the app yet, and the pool is empty.
    const pool = getSessionPool();
    await pool.initialize();
    if (!pool.clients.some(client => client.isAvailable())) {
      warnOnce('Automatic backup is due, but no Telegram account is available', { sourceGroupId: next.sourceGroupId });
      return;
    }

    // The counting took a moment; someone may have started or paused a run in it.
    if (isTaken(readState())) return;

    const { sourceGroupId, targetGroupIds } = next;
    const result = startBackup(sourceGroupId, targetGroupIds);
    if (!result.ok) return;
    auto.lastWarning = '';
    logger.info('Automatic backup started', { sourceGroupId, targetGroupIds, resumed: result.resumed });
  } catch (error) {
    warnOnce('Automatic backup check failed', { message: error instanceof Error ? error.message : String(error) });
  } finally {
    auto.checking = false;
  }
}

/** Called from instrumentation; only the first call in a process starts the timer. */
export function autostartAutoBackup(): { enabled: boolean; fileCount: number | null } {
  const fileCount = getAutoBackupFileCount();
  if (fileCount !== null && !auto.started) {
    auto.started = true;
    setInterval(() => { void checkAutoBackup(); }, CHECK_INTERVAL_MS).unref();
  }
  return { enabled: fileCount !== null, fileCount };
}
