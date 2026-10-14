import { randomUUID } from 'crypto';
import { getTelegramClient, isAuthKeyError, handleDeadSession } from '@/lib/telegram/client';
import { loadDiskIndex, backupCurrentDiskDb, invalidateDiskIndexCache } from '@/lib/diskIndex/storage';
import { logBackupEvent } from '@/lib/backupLogger';
import { notifyBackupEvent } from '@/lib/backupNotifications';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import {
  countLiveFiles,
  ensureFolderRowsForPaths,
  getBackupCandidateItems,
  getBackupMetadataDriftItems,
  listRequiredFolderPaths,
} from '@/lib/diskIndex/db';
import { createLogger } from '@/lib/logger';
import { getFloodWaitSeconds } from '@/lib/telegram/floodWait';
import { readState, writeState, isPaused, type TargetProgress } from './state';
import { getTargetBackupKeys, resetCaptionEditBreaker, syncBackupMetadata, uploadFileToTarget, withTimeout } from './fileTransfer';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';

const logger = createLogger('backup');

function isFloodWaitText(text: string): boolean {
  return getFloodWaitSeconds({ message: text }) !== null;
}

// Failures worth re-queueing when a paused backup resumes: the file was fine,
// the call was not. A flood-wait is pure rate limiting, and an expired file
// reference only means the handle went stale mid-transfer — the next attempt
// fetches the message again and gets a fresh one.
function isRetryableFailureText(text: string): boolean {
  return isFloodWaitText(text) || text.includes('FILE_REFERENCE_EXPIRED');
}

export function normalizeGroupId(id: string): string {
  const n = id.replace(/^-100/, '');
  if (/^\d+$/.test(n) && !id.startsWith('-')) return `-100${n}`;
  return id;
}

import { telegramPriorityStorage } from '@/lib/telegram/queue';

/**
 * Copy everything the targets are missing, then reconcile what drifted.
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
export async function runBackup(sourceGroupId: string, targetGroupIds: string[], isResume: boolean = false) {
  return telegramPriorityStorage.run('low', async () => {
    sourceGroupId = normalizeGroupId(sourceGroupId);
    targetGroupIds = targetGroupIds.map(normalizeGroupId);

  const state = readState()!;
  // Whether captions turned out to be editable is a fact about the accounts
  // signed in at the time, so each run works it out for itself.
  resetCaptionEditBreaker();
  const lifecycleEventId = randomUUID();
  const lifecycleEventType = isResume ? 'backup_resumed' : 'backup_started';
  const lifecyclePayload = {
    sourceGroupId,
    targetGroupIds,
    status: state.status,
    lastProcessedIndex: state.lastProcessedIndex,
  };

  logBackupEvent('info', lifecycleEventType, lifecyclePayload);
  insertBackupEvent({
    id: lifecycleEventId,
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

  const pauseRun = (lastProcessedIndex: number) => {
    state.status = 'paused';
    state.lastProcessedIndex = lastProcessedIndex;
    writeState(state);
  };

  try {
    state.currentFile = '1/5. Инициализация и авторизация сессии Telegram...';
    writeState(state);

    const client = await getTelegramClient();

    state.currentFile = '2/5. Проверка доступа к Telegram-группам...';
    writeState(state);

    const allGroupIds = [sourceGroupId, ...targetGroupIds];
    for (const gid of allGroupIds) {
      let isMember = false;
      try {
        await withTimeout(client.getEntity(gid), 30_000, `getEntity ${gid}`);
        isMember = true;
      } catch (err) {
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
    writeState(state);

    await loadDiskIndex(sourceGroupId);
    for (const tgId of targetGroupIds) {
      await loadDiskIndex(tgId);
    }

    state.currentFile = '4/5. Сравнение индексов и поиск кандидатов на бэкап...';
    writeState(state);

    const totalSourceFiles = await countLiveFiles(sourceGroupId);
    const backupCandidates: DiskIndexFileItem[] = (await getBackupCandidateItems(sourceGroupId, targetGroupIds))
      .map(item => ({ ...item, sourceGroupId, sourceMessageId: item.id }));

    // A flood-wait or a stale file reference says nothing about the file, so it
    // does not belong in the report a resumed run starts from. Nothing has to be
    // re-queued for it: the file is still missing from the target, so it is
    // already in the list above.
    if (isResume && state.failedFiles.some(file => isRetryableFailureText(file.reason))) {
      state.failedFiles = state.failedFiles.filter(file => !isRetryableFailureText(file.reason));
      state.errors = state.errors.filter(error => !isRetryableFailureText(error));
      writeState(state);
    }

    state.currentFile = '5/5. Анализ целевых индексов и подготовка ключей...';
    writeState(state);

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

    if (isPaused()) {
      pauseRun(state.lastProcessedIndex);
      return;
    }

    // A backup is a copy of a structure, not of a file list. Copies were being
    // written straight into `/Учебники/Химия` while no folder row for that path
    // existed in the target, and the drive lists a directory as `path = ?` — so
    // the folder was not in its parent's listing and none of the files under it
    // could be reached. Mirroring the source's folders first is what makes the
    // copies visible; it runs before the short-circuit below because a target
    // that needs no files may still be missing its folders.
    const sourceFolderPaths = await listRequiredFolderPaths(sourceGroupId);
    for (const tgId of targetGroupIds) {
      const folders = await ensureFolderRowsForPaths(tgId, sourceFolderPaths);
      if (folders.created > 0 || folders.revived > 0) {
        logger.info('Mirrored missing folder rows into the backup target', { targetGroupId: tgId, ...folders });
        invalidateDiskIndexCache(tgId);
      }
    }

    // Nothing to copy still leaves metadata drift to reconcile, and that stage
    // lives further down — only the truly-nothing-to-do case may short-circuit.
    if (backupCandidates.length === 0 && (await getBackupMetadataDriftItems(sourceGroupId, targetGroupIds)).length === 0) {
      state.total = totalSourceFiles;
      state.copied = 0;
      state.skipped = totalSourceFiles;
      state.failed = 0;
      state.lastProcessedIndex = totalSourceFiles > 0 ? totalSourceFiles - 1 : 0;
      state.currentFile = '';
      state.targets = targetGroupIds.map(groupId => ({ groupId, copied: 0, skipped: totalSourceFiles, failed: 0, status: 'completed' as const }));
      state.status = 'completed';
      writeState(state);
      const completedPayload = { sourceGroupId, targetGroupIds, status: state.status, copied: state.copied, skipped: state.skipped, failed: state.failed };
      logBackupEvent('info', 'backup_completed', completedPayload);
      insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: 'backup_completed', timestamp: Date.now(), payload: completedPayload });
      notifyBackupEvent('completed', { sourceGroupId, targetGroupIds, status: state.status, copied: state.copied, skipped: state.skipped, failed: state.failed }).catch(() => {});
      return;
    }

    const targetData: { keys: Set<string>; progress: TargetProgress }[] = [];
    for (const tgId of targetGroupIds) {
      const keys = existingByTarget.get(tgId) || new Set<string>();
      const progress = state.targets.find(t => t.groupId === tgId) || { groupId: tgId, copied: 0, skipped: 0, failed: 0, status: 'pending' as const };
      progress.status = 'running';
      targetData.push({ keys, progress });
    }

    // Counters describe this pass, and are recomputed from the index rather than
    // carried over. A resumed pass finds the files an earlier pass copied already
    // present in the target, so they are counted as skipped — which keeps
    // copied + skipped + failed within `total` instead of double-counting them.
    state.total = totalSourceFiles;
    const alreadyCurrent = Math.max(0, totalSourceFiles - backupCandidates.length);
    state.copied = 0;
    state.failed = 0;
    state.skipped = alreadyCurrent;
    state.targets = targetData.map(td => {
      td.progress.copied = 0;
      td.progress.failed = 0;
      td.progress.skipped = alreadyCurrent;
      return td.progress;
    });
    writeState(state);

    let lastHeartbeat = Date.now();
    const HEARTBEAT_INTERVAL_MS = 60_000;

    for (let i = 0; i < backupCandidates.length; i++) {
      if (isPaused()) {
        pauseRun(i);
        const payload = {
          sourceGroupId,
          targetGroupIds,
          status: state.status,
          currentFile: state.currentFile,
          lastProcessedIndex: state.lastProcessedIndex,
        };
        logBackupEvent('warn', 'backup_paused', payload);
        insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: 'backup_paused', timestamp: Date.now(), payload });
        notifyBackupEvent('paused', { sourceGroupId, targetGroupIds, status: state.status, currentFile: state.currentFile }).catch(() => {});
        return;
      }

      const file = backupCandidates[i];
      if (file === undefined) continue;
      state.currentFile = `[Копирование ${i + 1}/${backupCandidates.length}] ${file.path === '/' ? '' : file.path + '/'}${file.filename}`;
      state.lastProcessedIndex = i;

      for (const td of targetData) {
        if (isPaused()) {
          pauseRun(i);
          return;
        }

        const result = await uploadFileToTarget(client, file, sourceGroupId, td.progress.groupId, td.keys);

        if (result === 'paused') {
          pauseRun(i);
          return;
        } else if (result === 'copied') {
          td.progress.copied++;
          state.copied++;
        } else if (result === 'skipped') {
          td.progress.skipped++;
          state.skipped++;
          state.skippedFiles.push({ filename: file.filename, path: file.path, reason: 'Already exists in target' });
        } else if (result === 'metadataUpdated') {
          td.progress.skipped++;
          state.skipped++;
          state.skippedFiles.push({ filename: file.filename, path: file.path, reason: 'Metadata synced without file copy' });
        } else if (result === 'failed') {
          td.progress.failed++;
          state.failed++;
          state.failedFiles.push({ filename: file.filename, path: file.path, reason: 'Unknown' });
        } else {
          td.progress.failed++;
          state.failed++;
          state.errors.push(`${file.filename}: ${result.error}`);
          state.failedFiles.push({ filename: file.filename, path: file.path, reason: result.error });
        }

        if (isPaused()) {
          pauseRun(i);
          return;
        }
      }

      if (i % 10 === 0 || i === backupCandidates.length - 1) {
        writeState(state);
        lastHeartbeat = Date.now();
      } else if (Date.now() - lastHeartbeat >= HEARTBEAT_INTERVAL_MS) {
        // Keep updated_at fresh even when individual files take a long time,
        // so a healthy backup is never mistaken for a dead one.
        writeState(state);
        lastHeartbeat = Date.now();
      }
    }

    if (isPaused()) {
      pauseRun(state.lastProcessedIndex);
      return;
    }

    // Files whose bytes are already in the target but whose description, tags
    // or title drifted since. These are a metadata problem, not a missing-file
    // problem, so they are fixed in place — never by re-uploading.
    const driftItems = await getBackupMetadataDriftItems(sourceGroupId, targetGroupIds);
    for (let i = 0; i < driftItems.length; i++) {
      if (isPaused()) {
        pauseRun(state.lastProcessedIndex);
        return;
      }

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
          state.failedFiles.push({
            filename: drift.source.filename,
            path: drift.source.path,
            reason: 'Copy missing in target, will be re-copied on the next run',
          });
        }
      } catch (driftErr) {
        const message = driftErr instanceof Error ? driftErr.message : String(driftErr);
        state.errors.push(`${drift.source.filename}: ${message}`);
        state.failedFiles.push({ filename: drift.source.filename, path: drift.source.path, reason: message });
      }

      if (i % 10 === 0 || i === driftItems.length - 1) writeState(state);
    }

    if (isPaused()) {
      pauseRun(state.lastProcessedIndex);
      return;
    }

    for (const td of targetData) {
      state.currentFile = `Резервное копирование базы данных (disk.db) для группы ${td.progress.groupId}...`;
      writeState(state);

      // Files were already persisted into the shared disk.db via addItem()
      // during the copy loop (which also invalidated the cache). Do NOT call
      // saveDiskIndex here: it runs DELETE+INSERT from a possibly stale/cached
      // index snapshot and can wipe the freshly-written target rows.
      //
      // Instead: drop any cached index for the target so the UI reads the live
      // rows immediately (no forced re-index needed), then upload a fresh
      // disk.db snapshot into the target group itself so a later restore of
      // that group reflects the completed backup.
      // Second pass over the folders, this time from the target's own rows: a
      // copy can land under a path the source no longer has (a file renamed or
      // moved between passes), and that folder is just as unreachable as the
      // ones mirrored above. This is also what repairs a target left folderless
      // by an earlier run — nothing has to be re-indexed by hand.
      await ensureFolderRowsForPaths(td.progress.groupId, await listRequiredFolderPaths(td.progress.groupId));

      invalidateDiskIndexCache(td.progress.groupId);
      await backupCurrentDiskDb(td.progress.groupId);
      td.progress.status = 'completed';
    }

    if (isPaused()) {
      pauseRun(state.lastProcessedIndex);
      return;
    }

    state.status = 'completed';
    state.currentFile = '';
    writeState(state);
    const completedPayload = { sourceGroupId, targetGroupIds, status: state.status, copied: state.copied, skipped: state.skipped, failed: state.failed };
    logBackupEvent('info', 'backup_completed', completedPayload);
    insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: 'backup_completed', timestamp: Date.now(), payload: completedPayload });
    notifyBackupEvent('completed', { sourceGroupId, targetGroupIds, status: state.status, copied: state.copied, skipped: state.skipped, failed: state.failed }).catch(() => {});
  } catch (err: any) {
    if (isAuthKeyError(err)) {
      // Dead/expired session: stop immediately with a clear message instead of
      // letting GramJS loop forever on reconnects. Drop the bad session so the
      // user is forced to re-authenticate.
      await handleDeadSession().catch(() => {});
      state.status = 'failed';
      state.errors.push('Telegram session expired or was revoked (AUTH_KEY_UNREGISTERED). Please log in again.');
      writeState(state);
      const authPayload = { sourceGroupId, targetGroupIds, status: state.status, error: 'AUTH_KEY_UNREGISTERED' };
      logBackupEvent('error', 'backup_failed', authPayload);
      insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: 'backup_failed', timestamp: Date.now(), payload: authPayload });
      notifyBackupEvent('failed', authPayload).catch(() => {});
      return;
    }
    const isNetwork = err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' || err.message?.includes('network');
    state.status = isNetwork ? 'interrupted' : 'failed';
    state.errors.push(err.message);
    writeState(state);
    const failedPayload = { sourceGroupId, targetGroupIds, status: state.status, error: err.message };
    logBackupEvent('error', isNetwork ? 'backup_interrupted' : 'backup_failed', failedPayload);
    insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: isNetwork ? 'backup_interrupted' : 'backup_failed', timestamp: Date.now(), payload: failedPayload });
    notifyBackupEvent(isNetwork ? 'interrupted' : 'failed', { sourceGroupId, targetGroupIds, status: state.status, error: err.message }).catch(() => {});
  }
  });
}
