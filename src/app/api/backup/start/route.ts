import { NextResponse } from 'next/server';
import { logBackupEvent } from '@/lib/backupLogger';
import { notifyBackupEvent } from '@/lib/backupNotifications';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import { randomUUID } from 'crypto';
import { getTelegramClient } from '@/lib/telegram/client';
import { Api } from 'telegram';
import { CustomFile } from 'telegram/client/uploads';
import { loadDiskIndex, saveDiskIndex } from '@/lib/diskIndex/storage';
import { addItem } from '@/lib/diskIndex/operations';
import { createLogger } from '@/lib/logger';
import { getStateDb } from '@/lib/state/db';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';

const logger = createLogger('backup');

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

function readState(): BackupState | null {
  const row = getStateDb().prepare(`
    SELECT status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
           last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets
    FROM backup_state WHERE id = 1
  `).get() as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    status: row.status as BackupState['status'],
    sourceGroupId: row.source_group_id as string,
    targetGroupIds: JSON.parse(row.target_group_ids as string),
    startedAt: row.started_at as number,
    total: row.total as number,
    copied: row.copied as number,
    skipped: row.skipped as number,
    failed: row.failed as number,
    lastProcessedIndex: row.last_processed_index as number,
    currentFile: row.current_file as string,
    nextAllowedAt: row.next_allowed_at as number | undefined,
    errors: JSON.parse(row.errors as string),
    skippedFiles: JSON.parse(row.skipped_files as string),
    failedFiles: JSON.parse(row.failed_files as string),
    targets: JSON.parse(row.targets as string),
  };
}

function writeState(state: BackupState) {
  getStateDb().prepare(`
    INSERT INTO backup_state (
      id, status, source_group_id, target_group_ids, started_at, total, copied, skipped, failed,
      last_processed_index, current_file, next_allowed_at, errors, skipped_files, failed_files, targets, updated_at
    ) VALUES (
      1, @status, @sourceGroupId, @targetGroupIds, @startedAt, @total, @copied, @skipped, @failed,
      @lastProcessedIndex, @currentFile, @nextAllowedAt, @errors, @skippedFiles, @failedFiles, @targets, @updatedAt
    )
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status,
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

function isPaused(): boolean {
  const row = getStateDb().prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string } | undefined;
  return row?.status === 'paused';
}

/**
 * Atomically claim the backup slot. Returns true only if this call
 * transitioned the row from a non-running state (or no row) to 'running'.
 * Concurrent callers on any process will get false.
 */
function claimBackupSlot(sourceGroupId: string, targetGroupIds: string[]): boolean {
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

async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

async function copyMessageToTarget(
  client: any,
  sourceGroupId: string,
  targetGroupId: string,
  msgId: number,
  caption: string,
  filename: string,
): Promise<number> {
  const messages = await client.getMessages(sourceGroupId, { ids: [msgId] });
  const msg = messages[0];
  if (!msg || !msg.media) throw new Error(`Message ${msgId} not found`);

  const downloaded = await client.downloadMedia(msg, {}) as Buffer | null;
  if (!downloaded) throw new Error(`Download failed for message ${msgId}`);
  const buffer = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);

  const customFile = new CustomFile(filename, buffer.length, '', buffer);
  const fileHandle = await client.uploadFile({ file: customFile, workers: 1, maxBufferSize: buffer.length + 1 });
  const sent = await client.sendFile(targetGroupId, {
    file: fileHandle,
    caption,
    forceDocument: true,
    attributes: [new Api.DocumentAttributeFilename({ fileName: filename })],
  });
  return (sent as any).id as number;
}

async function uploadFileToTarget(
  client: any,
  file: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  targetKeys: Set<string>,
): Promise<'copied' | 'skipped' | 'failed' | 'paused' | { error: string }> {
  const key = `${file.path}::${file.filename}`;
  if (targetKeys.has(key)) return 'skipped';

  const MAX_RETRIES = 3;
  let lastErr: any;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (isPaused()) return 'paused';
    try {
      if (file.isChunked && file.chunkIds?.length) {
        // Copy each chunk to target group, preserving chunk metadata
        const newChunkIds: number[] = [];
        const uploadId = `backup-${file.id}-${Date.now()}`;

        for (let i = 0; i < file.chunkIds.length; i++) {
          const chunkMsgId = file.chunkIds[i];
          const chunkCaption = JSON.stringify({
            filename: file.filename,
            path: file.path,
            uploadId,
            chunkIndex: i,
            totalChunks: file.chunkIds.length,
            originalSize: file.size,
            mimeType: file.mimeType,
          });
          const newMsgId = await copyMessageToTarget(
            client, sourceGroupId, targetGroupId,
            chunkMsgId, chunkCaption, `${file.filename}.part${i}`,
          );
          newChunkIds.push(newMsgId);
          if (i < file.chunkIds.length - 1) await sleep(1000);
        }

        addItem(targetGroupId, {
          id: newChunkIds[0],
          type: 'file',
          filename: file.filename,
          path: file.path,
          size: file.size,
          mimeType: file.mimeType,
          date: Math.floor(Date.now() / 1000),
          description: file.description,
          author: file.author,
          year: file.year,
          coverUrl: file.coverUrl,
          category: file.category,
          isChunked: true,
          chunkIds: newChunkIds,
        });
        targetKeys.add(key);
        return 'copied';
      }

      // Regular (non-chunked) file
      const messages = await client.getMessages(sourceGroupId, { ids: [file.id] });
      const msg = messages[0];
      if (!msg || !msg.media) return { error: `Not found: ${file.filename}` };

      const downloaded = await client.downloadMedia(msg, {}) as Buffer | null;
      if (!downloaded) return { error: `Download failed: ${file.filename}` };
      const buffer = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);

      const metadata = JSON.stringify({
        filename: file.filename,
        path: file.path,
        mimeType: file.mimeType,
        description: file.description,
        author: file.author,
        year: file.year,
        coverUrl: file.coverUrl,
        category: file.category,
      });

      const customFile = new CustomFile(file.filename, buffer.length, '', buffer);
      const fileHandle = await client.uploadFile({ file: customFile, workers: 1, maxBufferSize: buffer.length + 1 });
      const sent = await client.sendFile(targetGroupId, {
        file: fileHandle,
        caption: metadata,
        forceDocument: true,
        attributes: [new Api.DocumentAttributeFilename({ fileName: file.filename })],
      });

      const doc = (sent as any).media?.document;
      addItem(targetGroupId, {
        id: (sent as any).id,
        type: 'file',
        filename: file.filename,
        path: file.path,
        size: parseInt(doc?.size || String(file.size)),
        mimeType: file.mimeType,
        date: (sent as any).date,
        description: file.description,
        author: file.author,
        year: file.year,
        coverUrl: file.coverUrl,
        category: file.category,
      });
      targetKeys.add(key);
      return 'copied';
    } catch (err: any) {
      lastErr = err;
      if (err.errorMessage === 'FLOOD_WAIT' || err.message?.includes('FLOOD_WAIT')) {
        const waitSec = (err.seconds || 30) + 2;
        const state = readState();
        if (state) {
          state.nextAllowedAt = Date.now() + waitSec * 1000;
          writeState(state);
        }
        await sleep(waitSec * 1000);
        continue;
      }
      const isNetwork = err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' || err.message?.includes('network') || err.message?.includes('connect');
      if (isNetwork && attempt < MAX_RETRIES) {
        await sleep(1000 * Math.pow(3, attempt - 1));
        continue;
      }
      if (attempt < MAX_RETRIES) {
        await sleep(1000 * attempt);
      }
    }
  }
  return { error: lastErr?.message || 'Unknown error' };
}

function normalizeGroupId(id: string): string {
  const n = id.replace(/^-100/, '');
  if (/^\d+$/.test(n) && !id.startsWith('-')) return `-100${n}`;
  return id;
}

async function runBackup(sourceGroupId: string, targetGroupIds: string[], resumeFrom: number = 0) {
  sourceGroupId = normalizeGroupId(sourceGroupId);
  targetGroupIds = targetGroupIds.map(normalizeGroupId);
  const isResume = resumeFrom > 0;

  // State row was already written atomically by the caller (claimBackupSlot or resumeBackupSlot)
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

  try {
    const client = await getTelegramClient();

    // Resolve all group entities upfront via dialogs to populate gramjs entity cache
    const dialogs = await client.getDialogs({ limit: 500 });
    const allGroupIds = [sourceGroupId, ...targetGroupIds];
    for (const gid of allGroupIds) {
      const numId = BigInt(gid.replace(/^-100/, ''));
      const found = dialogs.find((d: any) => {
        const eid = d.entity?.id;
        return eid !== undefined && BigInt(eid) === numId;
      });
      if (!found) {
        throw new Error(`Account is not a member of group ${gid}. Please join the group first.`);
      }
    }

    const sourceIndex = await loadDiskIndex(sourceGroupId);

    const allSourceFiles: DiskIndexFileItem[] = [];
    for (const items of Object.values(sourceIndex.items)) {
      for (const item of items) {
        if (item.type === 'file') allSourceFiles.push(item);
      }
    }

    state.total = allSourceFiles.length;
    writeState(state);

    // Load all target indexes and build key sets
    const targetData: { keys: Set<string>; progress: TargetProgress }[] = [];
    for (const tgId of targetGroupIds) {
      const idx = await loadDiskIndex(tgId);
      const keys = new Set<string>();
      for (const items of Object.values(idx.items)) {
        for (const item of items) {
          if (item.type === 'file') keys.add(`${item.path}::${item.filename}`);
        }
      }
      const progress = state.targets.find(t => t.groupId === tgId) || { groupId: tgId, copied: 0, skipped: 0, failed: 0, status: 'pending' as const };
      progress.status = 'running';
      targetData.push({ keys, progress });
    }
    writeState(state);

    // Process files sequentially across all targets
    for (let i = resumeFrom; i < allSourceFiles.length; i++) {
      // Check for pause signal
      if (isPaused()) {
        state.status = 'paused';
        state.lastProcessedIndex = i;
        writeState(state);
        const payload = {
          sourceGroupId,
          targetGroupIds,
          status: state.status,
          currentFile: state.currentFile,
          lastProcessedIndex: state.lastProcessedIndex,
        };
        logBackupEvent('warn', 'backup_paused', payload);
        insertBackupEvent({
          id: randomUUID(),
          groupId: sourceGroupId,
          eventType: 'backup_paused',
          timestamp: Date.now(),
          payload,
        });
        notifyBackupEvent('paused', {
          sourceGroupId,
          targetGroupIds,
          status: state.status,
          currentFile: state.currentFile,
        }).catch(() => {});
        return;
      }

      const file = allSourceFiles[i];
      state.currentFile = file.filename;
      state.lastProcessedIndex = i;
      writeState(state);

      for (const td of targetData) {
        if (isPaused()) {
          state.status = 'paused';
          state.lastProcessedIndex = i;
          writeState(state);
          return;
        }

        const result = await uploadFileToTarget(client, file, sourceGroupId, td.progress.groupId, td.keys);

        if (result === 'paused') {
          state.status = 'paused';
          state.lastProcessedIndex = i;
          writeState(state);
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
        writeState(state);

        // Rate limit delay between uploads
        await sleep(1000);
      }
    }

    // Save all target indexes
    for (const td of targetData) {
      const finalIndex = await loadDiskIndex(td.progress.groupId);
      await saveDiskIndex(finalIndex, td.progress.groupId);
      td.progress.status = 'completed';
    }

    state.status = 'completed';
    state.currentFile = '';
    writeState(state);
    const completedPayload = {
      sourceGroupId,
      targetGroupIds,
      status: state.status,
      copied: state.copied,
      skipped: state.skipped,
      failed: state.failed,
    };
    logBackupEvent('info', 'backup_completed', completedPayload);
    insertBackupEvent({
      id: randomUUID(),
      groupId: sourceGroupId,
      eventType: 'backup_completed',
      timestamp: Date.now(),
      payload: completedPayload,
    });
    notifyBackupEvent('completed', {
      sourceGroupId,
      targetGroupIds,
      status: state.status,
      copied: state.copied,
      skipped: state.skipped,
      failed: state.failed,
    }).catch(() => {});
  } catch (err: any) {
    // Check if it's a network interruption
    const isNetwork = err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' || err.message?.includes('network');
    state.status = isNetwork ? 'interrupted' : 'failed';
    state.errors.push(err.message);
    writeState(state);
    const failedPayload = {
      sourceGroupId,
      targetGroupIds,
      status: state.status,
      error: err.message,
    };
    logBackupEvent('error', isNetwork ? 'backup_interrupted' : 'backup_failed', failedPayload);
    insertBackupEvent({
      id: randomUUID(),
      groupId: sourceGroupId,
      eventType: isNetwork ? 'backup_interrupted' : 'backup_failed',
      timestamp: Date.now(),
      payload: failedPayload,
    });
    notifyBackupEvent(isNetwork ? 'interrupted' : 'failed', {
      sourceGroupId,
      targetGroupIds,
      status: state.status,
      error: err.message,
    }).catch(() => {});
  }
}

export async function POST(req: Request) {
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

    // Resume from pause or interruption — atomically flip status back to running
    if (existing && (existing.status === 'paused' || existing.status === 'interrupted')) {
      if (existing.sourceGroupId === normSource &&
          JSON.stringify([...existing.targetGroupIds].sort()) === JSON.stringify([...normTargets].sort())) {
        const resumed = getStateDb().transaction(() => {
          const row = getStateDb().prepare(`SELECT status FROM backup_state WHERE id = 1`).get() as { status: string } | undefined;
          if (!row || (row.status !== 'paused' && row.status !== 'interrupted')) return false;
          getStateDb().prepare(`UPDATE backup_state SET status = 'running', next_allowed_at = NULL, updated_at = ? WHERE id = 1`).run(Date.now());
          return true;
        })();
        if (!resumed) {
          return NextResponse.json({ error: 'Backup already in progress' }, { status: 409 });
        }
        runBackup(normSource, normTargets, existing.lastProcessedIndex).catch(err => logger.error('runBackup failed', { message: err?.message }));
        return NextResponse.json({ ok: true, resumed: true });
      }
    }

    if (!claimBackupSlot(normSource, normTargets)) {
      return NextResponse.json({ error: 'Backup already in progress' }, { status: 409 });
    }

    runBackup(normSource, normTargets, 0).catch(err => logger.error('runBackup failed', { message: err?.message }));
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
