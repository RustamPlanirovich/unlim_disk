import { randomUUID } from 'crypto';
import { getTelegramClient, isAuthKeyError, handleDeadSession } from '@/lib/telegram/client';
import { loadDiskIndex, backupCurrentDiskDb, invalidateDiskIndexCache } from '@/lib/diskIndex/storage';
import { logBackupEvent } from '@/lib/backupLogger';
import { notifyBackupEvent } from '@/lib/backupNotifications';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import {
  countLiveFiles,
  ensureFolderRowsForPaths,
  ensureGroupFolderRows,
  getBackupCandidateItems,
  getBackupMetadataDriftItems,
  listRequiredFolderPaths,
} from '@/lib/diskIndex/db';
import { createLogger } from '@/lib/logger';
import { processSingleton } from '@/lib/core/processSingleton';
import {
  readState,
  writeState,
  backupRunControl,
  startBackupHeartbeat,
  type BackupRunControl,
  type BackupState,
  type TargetProgress,
} from './state';
import { getTargetBackupKeys, resetCaptionEditBreaker, sleep, syncBackupMetadata, uploadFileToTarget, withTimeout } from './fileTransfer';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';
import { telegramPriorityStorage } from '@/lib/telegram/queue';

const logger = createLogger('backup');

export function normalizeGroupId(id: string): string {
  const n = id.replace(/^-100/, '');
  if (/^\d+$/.test(n) && !id.startsWith('-')) return `-100${n}`;
  return id;
}

/** How often the state row is rewritten while files go by, at most. */
const STATE_WRITE_INTERVAL_MS = 60_000;

/**
 * How long a new runner waits for an earlier one to leave: longer than the
 * longest single Telegram call a runner can be inside (a 30-minute transfer,
 * see fileTransfer.ts), so only a hung runner outlasts it.
 */
const EARLIER_RUNNER_WAIT_MS = 40 * 60_000;

/**
 * Run ids of the runners executing in this process.
 *
 * Backups run only inside the server process (see markOrphanedBackupInterrupted),
 * so this sees every runner there is, and after a restart there are none.
 * Process-wide (see processSingleton): a copy per chunk would let the start
 * route's runner miss the one the previous request started.
 */
const activeRunners = processSingleton('backupActiveRunners', () => new Set<string>());

/**
 * Waits until no runner of an earlier run is still executing here. Returns
 * false if this run was paused or superseded in the meantime.
 *
 * A pause is seen between Telegram calls, and a single forward can take
 * minutes. A resume in that window used to start a second runner next to the
 * first; both computed the same candidate list, and both copied its first file.
 * The earlier runner now sees the new run id at its next check and leaves
 * without touching the row — this is the other half of that handshake: the new
 * runner starts once it has, and so finds that file already in the target.
 */
async function waitForEarlierRunners(run: BackupRunControl): Promise<boolean> {
  let announced = false;
  const giveUpAt = Date.now() + EARLIER_RUNNER_WAIT_MS;
  while ([...activeRunners].some(id => id !== run.runId)) {
    if (run.shouldStop()) return false;
    if (Date.now() > giveUpAt) {
      // Every call the earlier runner can be inside is bounded well below
      // this, so it is hung rather than busy. One possibly doubled copy is a
      // better outcome than a backup that never resumes.
      logger.warn('Earlier backup runner did not leave in time, starting anyway', { runId: run.runId });
      break;
    }
    if (!announced) {
      const state = readState();
      if (state?.runId === run.runId) {
        state.currentFile = 'Ожидание: предыдущий запуск дописывает текущий файл...';
        writeState(state);
      }
      announced = true;
    }
    await sleep(1000);
  }
  return !run.shouldStop();
}

/**
 * Copy everything each target is missing, then reconcile what drifted.
 *
 * `runId` is the run this runner works for, as issued by claimBackupSlot or
 * resumeBackupSlot. It is checked wherever a pause is: as soon as the row names
 * another run, this one leaves without writing — see writeState.
 *
 * `isResume` is a flag and not an offset on purpose. The candidate list is not a
 * fixed queue — it is recomputed from the index on every pass and holds only
 * what is still missing, so it shrinks as the run copies. Resuming a paused run
 * at the index it stopped on therefore skips that many files off the *front of a
 * different list*: a run paused at 84 and resumed copied 1332 of 1416 remaining
 * files and reported itself complete, while 84 files it had never touched stayed
 * missing from the target for good. Every pass now starts at the beginning of a
 * freshly computed list; the files already copied are simply no longer in it.
 */
export async function runBackup(
  sourceGroupId: string,
  targetGroupIds: string[],
  runId: string,
  isResume: boolean = false,
): Promise<void> {
  return telegramPriorityStorage.run('low', async () => {
    const run = backupRunControl(runId);
    activeRunners.add(runId);
    const stopHeartbeat = startBackupHeartbeat(runId);
    try {
      if (!(await waitForEarlierRunners(run))) return;
      await runPass(normalizeGroupId(sourceGroupId), targetGroupIds.map(normalizeGroupId), run, isResume);
    } finally {
      stopHeartbeat();
      activeRunners.delete(runId);
    }
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

async function runPass(sourceGroupId: string, targetGroupIds: string[], run: BackupRunControl, isResume: boolean) {
  const loaded = readState();
  if (loaded?.runId !== run.runId) return;
  const state: BackupState = loaded;

  // Whether captions turned out to be editable is a fact about the accounts
  // signed in at the time, so each run works it out for itself.
  resetCaptionEditBreaker();
  const lifecycleEventType = isResume ? 'backup_resumed' : 'backup_started';
  const lifecyclePayload = {
    sourceGroupId,
    targetGroupIds,
    status: state.status,
    lastProcessedIndex: state.lastProcessedIndex,
  };

  logBackupEvent('info', lifecycleEventType, lifecyclePayload);
  insertBackupEvent({
    id: randomUUID(),
    groupId: sourceGroupId,
    eventType: lifecycleEventType,
    timestamp: Date.now(),
    payload: lifecyclePayload,
  });
  notifyBackupEvent(isResume ? 'resumed' : 'started', {
    sourceGroupId,
    targetGroupIds,
    status: state.status,
  }).catch(() => {});

  // Every place the run may be told to stop. A pause is recorded as one; a run
  // that was superseded leaves without writing, since the row is another run's.
  const stopRequested = (): boolean => {
    const reason = run.stopReason();
    if (reason === null) return false;
    if (reason === 'paused') {
      state.status = 'paused';
      writeState(state);
    } else {
      logger.info('Backup run superseded by a newer one, leaving', { runId: run.runId });
    }
    return true;
  };

  // A write that lands nowhere means the row is no longer this run's.
  const persist = (): boolean => {
    if (writeState(state)) return true;
    logger.info('Backup state belongs to another run now, leaving', { runId: run.runId });
    return false;
  };

  // The report lists are keyed by the copy they describe — source file and
  // target — so a file that fails twice is one entry, and `failed` stays the
  // number of entries (up to the display cap in writeState).
  const reportKey = (entry: { sourceId?: number; targetGroupId?: string }) => `${entry.targetGroupId ?? ''}\u0000${entry.sourceId ?? ''}`;
  const recordFailure = (file: DiskIndexFileItem, targetGroupId: string, reason: string, asError: boolean): boolean => {
    const key = reportKey({ sourceId: file.id, targetGroupId });
    const isNew = !state.failedFiles.some(entry => reportKey(entry) === key);
    state.failedFiles = state.failedFiles.filter(entry => reportKey(entry) !== key);
    state.failedFiles.push({ filename: file.filename, path: file.path, reason, sourceId: file.id, targetGroupId });
    const errorText = `${file.filename}: ${reason}`;
    if (asError && !state.errors.includes(errorText)) state.errors.push(errorText);
    return isNew;
  };
  const recordSkip = (file: DiskIndexFileItem, targetGroupId: string, reason: string) => {
    const key = reportKey({ sourceId: file.id, targetGroupId });
    state.skippedFiles = state.skippedFiles.filter(entry => reportKey(entry) !== key);
    state.skippedFiles.push({ filename: file.filename, path: file.path, reason, sourceId: file.id, targetGroupId });
  };

  try {
    state.currentFile = '1/5. Инициализация и авторизация сессии Telegram...';
    if (!persist()) return;

    const client = await getTelegramClient();

    state.currentFile = '2/5. Проверка доступа к Telegram-группам...';
    if (!persist()) return;

    const allGroupIds = [sourceGroupId, ...targetGroupIds];
    for (const gid of allGroupIds) {
      let isMember = false;
      try {
        await withTimeout(client.getEntity(gid), 30_000, `getEntity ${gid}`);
        isMember = true;
      } catch {
        // Fallback if getEntity fails (e.g., access hash not cached)
      }

      if (!isMember) {
        const numId = BigInt(gid.replace(/^-100/, ''));
        // Fallback to iterating dialogs without a limit until we find it
        for await (const dialog of client.iterDialogs({ limit: 500 })) {
          const eid = dialog.entity?.id;
          if (eid !== undefined && eid.toString() === numId.toString()) {
            isMember = true;
            break;
          }
        }
      }

      if (!isMember) {
        throw new Error(`Account is not a member of group ${gid}. Please join the group first.`);
      }
    }

    state.currentFile = '3/5. Загрузка и синхронизация индексов (disk.db)...';
    if (!persist()) return;

    await loadDiskIndex(sourceGroupId);
    for (const tgId of targetGroupIds) {
      await loadDiskIndex(tgId);
    }

    state.currentFile = '4/5. Сравнение индексов и поиск кандидатов на бэкап...';
    if (!persist()) return;

    const totalSourceFiles = await countLiveFiles(sourceGroupId);
    const candidates = await getBackupCandidateItems(sourceGroupId, targetGroupIds);

    // Per target: a file one target holds and another lacks is copied to the
    // one that lacks it, and counted as already there for the other.
    const missingPerTarget = new Map<string, number>(targetGroupIds.map(id => [id, 0]));
    for (const candidate of candidates) {
      for (const gid of candidate.missingTargets) missingPerTarget.set(gid, (missingPerTarget.get(gid) ?? 0) + 1);
    }
    const alreadyCurrent = (gid: string) => Math.max(0, totalSourceFiles - (missingPerTarget.get(gid) ?? 0));

    state.currentFile = '5/5. Анализ целевых индексов и подготовка ключей...';
    if (!persist()) return;

    const existingByTarget = new Map<string, Set<string>>();
    for (const tgId of targetGroupIds) {
      const idx = await loadDiskIndex(tgId);
      const keys = new Set<string>();
      for (const items of Object.values(idx.items)) {
        for (const item of items) {
          if (item.type === 'file') {
            for (const key of getTargetBackupKeys(item)) keys.add(key);
          }
        }
      }
      existingByTarget.set(tgId, keys);
    }

    if (stopRequested()) return;

    // A backup is a copy of a structure, not of a file list. Copies were being
    // written straight into `/Учебники/Химия` while no folder row for that path
    // existed in the target, and the drive lists a directory as `path = ?` — so
    // the folder was not in its parent's listing and none of the files under it
    // could be reached. Every write now brings its folders along; mirroring the
    // source's folders here adds the empty ones, and runs before the
    // short-circuit below because a target that needs no files may still be
    // missing its folders.
    const sourceFolderPaths = await listRequiredFolderPaths(sourceGroupId);
    for (const tgId of targetGroupIds) {
      const folders = await ensureFolderRowsForPaths(tgId, sourceFolderPaths);
      if (folders.created > 0 || folders.revived > 0) {
        logger.info('Mirrored missing folder rows into the backup target', { targetGroupId: tgId, ...folders });
        invalidateDiskIndexCache(tgId);
      }
    }

    // Counters describe this pass and are recomputed from the index rather than
    // carried over, so the lists that explain them start over with them: a
    // resumed pass used to reset the counters and keep the lists, and every
    // file that failed again was listed twice while counted once. A file an
    // earlier pass gave up on is still missing, so it is in this pass's list and
    // gets its entry back if it fails again.
    const targetData: { keys: Set<string>; progress: TargetProgress }[] = targetGroupIds.map(gid => ({
      keys: existingByTarget.get(gid) ?? new Set<string>(),
      progress: { groupId: gid, copied: 0, skipped: alreadyCurrent(gid), failed: 0, status: 'running' },
    }));
    state.total = totalSourceFiles;
    state.copied = 0;
    state.failed = 0;
    state.skipped = targetData.reduce((sum, td) => sum + td.progress.skipped, 0);
    state.errors = [];
    state.skippedFiles = [];
    state.failedFiles = [];
    delete state.nextAllowedAt;
    state.targets = targetData.map(td => td.progress);

    // Nothing to copy still leaves metadata drift to reconcile, and that stage
    // lives further down — only the truly-nothing-to-do case may short-circuit.
    if (candidates.length === 0 && (await getBackupMetadataDriftItems(sourceGroupId, targetGroupIds)).length === 0) {
      state.lastProcessedIndex = totalSourceFiles > 0 ? totalSourceFiles - 1 : 0;
      state.currentFile = '';
      for (const td of targetData) td.progress.status = 'completed';
      state.status = 'completed';
      if (!persist()) return;
      const completedPayload = { sourceGroupId, targetGroupIds, status: state.status, copied: state.copied, skipped: state.skipped, failed: state.failed };
      logBackupEvent('info', 'backup_completed', completedPayload);
      insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: 'backup_completed', timestamp: Date.now(), payload: completedPayload });
      notifyBackupEvent('completed', completedPayload).catch(() => {});
      return;
    }

    if (!persist()) return;
    let lastWrite = Date.now();

    for (let i = 0; i < candidates.length; i++) {
      if (run.stopReason() === 'paused') {
        const payload = {
          sourceGroupId,
          targetGroupIds,
          status: 'paused',
          currentFile: state.currentFile,
          lastProcessedIndex: state.lastProcessedIndex,
        };
        logBackupEvent('warn', 'backup_paused', payload);
        insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: 'backup_paused', timestamp: Date.now(), payload });
        notifyBackupEvent('paused', { sourceGroupId, targetGroupIds, status: 'paused', currentFile: state.currentFile }).catch(() => {});
      }
      if (stopRequested()) return;

      const candidate = candidates[i];
      if (candidate === undefined) continue;
      const file: DiskIndexFileItem = { ...candidate.item, sourceGroupId, sourceMessageId: candidate.item.id };
      state.currentFile = `[Копирование ${i + 1}/${candidates.length}] ${file.path === '/' ? '' : file.path + '/'}${file.filename}`;
      state.lastProcessedIndex = i;

      for (const td of targetData) {
        // Already counted for this target, in alreadyCurrent.
        if (!candidate.missingTargets.includes(td.progress.groupId)) continue;
        if (stopRequested()) return;

        const result = await uploadFileToTarget(client, file, sourceGroupId, td.progress.groupId, td.keys, run);

        if (result === 'paused') {
          stopRequested();
          return;
        } else if (result === 'copied') {
          td.progress.copied++;
          state.copied++;
        } else if (result === 'skipped') {
          td.progress.skipped++;
          state.skipped++;
          recordSkip(file, td.progress.groupId, 'Already exists in target');
        } else if (result === 'metadataUpdated') {
          td.progress.skipped++;
          state.skipped++;
          recordSkip(file, td.progress.groupId, 'Metadata synced without file copy');
        } else {
          td.progress.failed++;
          state.failed++;
          if (result === 'failed') recordFailure(file, td.progress.groupId, 'Unknown', false);
          else recordFailure(file, td.progress.groupId, result.error, true);
        }

        if (stopRequested()) return;
      }

      if (i % 10 === 0 || i === candidates.length - 1 || Date.now() - lastWrite >= STATE_WRITE_INTERVAL_MS) {
        if (!persist()) return;
        lastWrite = Date.now();
      }
    }

    if (stopRequested()) return;

    // A copy whose metadata could not be synced was counted as already there
    // (it is in the target); a failure moves it to the failed column, once.
    const failDrift = (source: DiskIndexFileItem, targetGroupId: string, reason: string, asError: boolean) => {
      if (!recordFailure(source, targetGroupId, reason, asError)) return;
      const progress = targetData.find(td => td.progress.groupId === targetGroupId)?.progress;
      if (progress === undefined || progress.skipped === 0) return;
      progress.skipped--;
      progress.failed++;
      state.skipped--;
      state.failed++;
    };

    // Files whose bytes are already in the target but whose description, tags
    // or title drifted since. These are a metadata problem, not a missing-file
    // problem, so they are fixed in place — never by re-uploading.
    const driftItems = await getBackupMetadataDriftItems(sourceGroupId, targetGroupIds);
    for (let i = 0; i < driftItems.length; i++) {
      if (stopRequested()) return;

      const drift = driftItems[i];
      if (drift === undefined) continue;

      state.currentFile = `[Синхронизация метаданных ${i + 1}/${driftItems.length}] ${drift.source.filename}`;

      try {
        const synced = await syncBackupMetadata(
          client,
          { ...drift.source, sourceGroupId, sourceMessageId: drift.source.id },
          sourceGroupId,
          drift.targetGroupId,
          drift.target,
        );
        if (!synced) {
          // The copy is gone from Telegram; its index row has been dropped, so
          // the next run picks the file up as an ordinary candidate.
          failDrift(drift.source, drift.targetGroupId, 'Copy missing in target, will be re-copied on the next run', false);
        }
      } catch (driftErr) {
        failDrift(drift.source, drift.targetGroupId, messageOf(driftErr), true);
      }

      if (i % 10 === 0 || i === driftItems.length - 1) {
        if (!persist()) return;
      }
    }

    if (stopRequested()) return;

    for (const td of targetData) {
      state.currentFile = `Резервное копирование базы данных (disk.db) для группы ${td.progress.groupId}...`;
      if (!persist()) return;

      // Files were already persisted into the shared disk.db via addItem()
      // during the copy loop (which also invalidated the cache). Do NOT call
      // saveDiskIndex here: it runs DELETE+INSERT from a possibly stale/cached
      // index snapshot and can wipe the freshly-written target rows.
      //
      // Instead: drop any cached index for the target so the UI reads the live
      // rows immediately (no forced re-index needed), then upload a fresh
      // disk.db snapshot into the target group itself so a later restore of
      // that group reflects the completed backup.
      //
      // Second pass over the folders, this time from the target's own rows: a
      // target left folderless by a run before the write layer kept folders is
      // repaired here, with nothing re-indexed by hand.
      await ensureGroupFolderRows(td.progress.groupId);

      invalidateDiskIndexCache(td.progress.groupId);
      await backupCurrentDiskDb(td.progress.groupId);
      td.progress.status = 'completed';
    }

    if (stopRequested()) return;

    state.status = 'completed';
    state.currentFile = '';
    if (!persist()) return;
    const completedPayload = { sourceGroupId, targetGroupIds, status: state.status, copied: state.copied, skipped: state.skipped, failed: state.failed };
    logBackupEvent('info', 'backup_completed', completedPayload);
    insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: 'backup_completed', timestamp: Date.now(), payload: completedPayload });
    notifyBackupEvent('completed', completedPayload).catch(() => {});
  } catch (err: unknown) {
    // A superseded run's failure is not the current run's to report.
    if (run.stopReason() === 'superseded') {
      logger.warn('Superseded backup run ended with an error', { runId: run.runId, message: messageOf(err) });
      return;
    }
    if (isAuthKeyError(err)) {
      // Dead/expired session: stop instead of letting GramJS loop on reconnects.
      // With other accounts still in the pool only that one is dropped, and the
      // run is resumable — it used to fail outright with "please log in again"
      // although the remaining accounts could carry on. Only with no usable
      // account left is it a failure that needs a new login.
      const noSessionsLeft = await handleDeadSession().catch(() => true);
      state.status = noSessionsLeft ? 'failed' : 'interrupted';
      state.errors.push(noSessionsLeft
        ? 'Сессия Telegram истекла или отозвана, других аккаунтов нет. Войдите заново в настройках.'
        : 'Одна из сессий Telegram отозвана и отключена; бэкап можно продолжить на остальных аккаунтах.');
      writeState(state);
      const eventType = noSessionsLeft ? 'backup_failed' : 'backup_interrupted';
      const authPayload = { sourceGroupId, targetGroupIds, status: state.status, error: 'AUTH_KEY_UNREGISTERED' };
      logBackupEvent('error', eventType, authPayload);
      insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType, timestamp: Date.now(), payload: authPayload });
      notifyBackupEvent(noSessionsLeft ? 'failed' : 'interrupted', authPayload).catch(() => {});
      return;
    }
    const message = messageOf(err);
    const code = codeOf(err);
    const isNetwork = code === 'ECONNRESET' || code === 'ETIMEDOUT' || message.includes('network');
    state.status = isNetwork ? 'interrupted' : 'failed';
    if (!state.errors.includes(message)) state.errors.push(message);
    writeState(state);
    const failedPayload = { sourceGroupId, targetGroupIds, status: state.status, error: message };
    logBackupEvent('error', isNetwork ? 'backup_interrupted' : 'backup_failed', failedPayload);
    insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: isNetwork ? 'backup_interrupted' : 'backup_failed', timestamp: Date.now(), payload: failedPayload });
    notifyBackupEvent(isNetwork ? 'interrupted' : 'failed', failedPayload).catch(() => {});
  }
}
