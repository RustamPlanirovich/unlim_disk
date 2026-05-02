import { randomUUID } from 'crypto';
import { getTelegramClient } from '@/lib/telegram/client';
import { loadDiskIndex, saveDiskIndex } from '@/lib/diskIndex/storage';
import { logBackupEvent } from '@/lib/backupLogger';
import { notifyBackupEvent } from '@/lib/backupNotifications';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import { createLogger } from '@/lib/logger';
import { getFloodWaitSeconds } from '@/lib/telegram/floodWait';
import { readState, writeState, isPaused, type TargetProgress } from './state';
import { getBackupKeys, getTargetBackupKeys, uploadFileToTarget, sleep } from './fileTransfer';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';

const logger = createLogger('backup');

function isFloodWaitText(text: string): boolean {
  return getFloodWaitSeconds({ message: text }) !== null;
}

function hasBackedUpFile(file: DiskIndexFileItem, targetKeys: Set<string>): boolean {
  return getBackupKeys(file).some(key => targetKeys.has(key));
}

export function normalizeGroupId(id: string): string {
  const n = id.replace(/^-100/, '');
  if (/^\d+$/.test(n) && !id.startsWith('-')) return `-100${n}`;
  return id;
}

export async function runBackup(sourceGroupId: string, targetGroupIds: string[], resumeFrom: number = 0) {
  sourceGroupId = normalizeGroupId(sourceGroupId);
  targetGroupIds = targetGroupIds.map(normalizeGroupId);
  const isResume = resumeFrom > 0;

  const state = readState()!;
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
    const client = await getTelegramClient();

    const allGroupIds = [sourceGroupId, ...targetGroupIds];
    for (const gid of allGroupIds) {
      let isMember = false;
      try {
        await client.getEntity(gid);
        isMember = true;
      } catch (err) {
        // Fallback if getEntity fails (e.g., access hash not cached)
      }

      if (!isMember) {
        const numId = BigInt(gid.replace(/^-100/, ''));
        // Fallback to iterating dialogs without a limit until we find it
        for await (const dialog of client.iterDialogs({})) {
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

    const sourceIndex = await loadDiskIndex(sourceGroupId);
    const allSourceFiles: DiskIndexFileItem[] = [];
    for (const items of Object.values(sourceIndex.items)) {
      for (const item of items) {
        if (item.type === 'file') allSourceFiles.push({ ...item, sourceGroupId, sourceMessageId: item.id });
      }
    }
    let effectiveResumeFrom = resumeFrom;

    if (isResume && state.failedFiles.length > 0) {
      const retryableFailures = state.failedFiles.filter(file => isFloodWaitText(file.reason));
      if (retryableFailures.length > 0) {
        const retryKeys = new Set(retryableFailures.map(file => `${file.path}\0${file.filename}`));
        const retryIndexes = allSourceFiles
          .map((file, index) => retryKeys.has(`${file.path}\0${file.filename}`) ? index : -1)
          .filter(index => index >= 0);

        if (retryIndexes.length > 0) {
          effectiveResumeFrom = Math.min(effectiveResumeFrom, ...retryIndexes);
          state.lastProcessedIndex = effectiveResumeFrom;
        }

        state.failedFiles = state.failedFiles.filter(file => !isFloodWaitText(file.reason));
        state.errors = state.errors.filter(error => !isFloodWaitText(error));
        state.failed = Math.max(0, state.failed - retryableFailures.length);
        state.targets = state.targets.map(target => ({
          ...target,
          failed: Math.max(0, target.failed - retryableFailures.length),
        }));
        writeState(state);
      }
    }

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

    if (targetGroupIds.length > 0 && targetGroupIds.every(tgId => {
      const keys = existingByTarget.get(tgId);
      return keys && allSourceFiles.every(file => hasBackedUpFile(file, keys));
    })) {
      state.total = allSourceFiles.length;
      state.copied = 0;
      state.skipped = allSourceFiles.length;
      state.failed = 0;
      state.lastProcessedIndex = allSourceFiles.length > 0 ? allSourceFiles.length - 1 : 0;
      state.currentFile = '';
      state.targets = targetGroupIds.map(groupId => ({ groupId, copied: 0, skipped: allSourceFiles.length, failed: 0, status: 'completed' as const }));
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

    state.total = allSourceFiles.length;
    writeState(state);

    for (let i = effectiveResumeFrom; i < allSourceFiles.length; i++) {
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

      const file = allSourceFiles[i];
      if (file === undefined) continue;
      state.currentFile = file.filename;
      state.lastProcessedIndex = i;
      writeState(state);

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

        writeState(state);
        await sleep(300);
      }
    }

    if (isPaused()) {
      pauseRun(state.lastProcessedIndex);
      return;
    }

    for (const td of targetData) {
      const finalIndex = await loadDiskIndex(td.progress.groupId);
      await saveDiskIndex(finalIndex, td.progress.groupId);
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
    const isNetwork = err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' || err.message?.includes('network');
    state.status = isNetwork ? 'interrupted' : 'failed';
    state.errors.push(err.message);
    writeState(state);
    const failedPayload = { sourceGroupId, targetGroupIds, status: state.status, error: err.message };
    logBackupEvent('error', isNetwork ? 'backup_interrupted' : 'backup_failed', failedPayload);
    insertBackupEvent({ id: randomUUID(), groupId: sourceGroupId, eventType: isNetwork ? 'backup_interrupted' : 'backup_failed', timestamp: Date.now(), payload: failedPayload });
    notifyBackupEvent(isNetwork ? 'interrupted' : 'failed', { sourceGroupId, targetGroupIds, status: state.status, error: err.message }).catch(() => {});
  }
}
