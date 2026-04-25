import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getTelegramClient } from '@/lib/telegram/client';
import { Api } from 'telegram';
import { CustomFile } from 'telegram/client/uploads';
import { loadDiskIndex, saveDiskIndex } from '@/lib/diskIndex/storage';
import { addItem } from '@/lib/diskIndex/operations';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';

const DATA_DIR = path.join(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'backup-state.json');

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
  if (!fs.existsSync(STATE_FILE)) return null;
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')); } catch { return null; }
}

function writeState(state: BackupState) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmp, STATE_FILE);
}

function isPaused(): boolean {
  const s = readState();
  return s?.status === 'paused';
}

async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

async function uploadFileToTarget(
  client: any,
  file: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  targetIndex: any,
  targetKeys: Set<string>,
): Promise<'copied' | 'skipped' | 'failed' | 'paused' | { error: string }> {
  const key = `${file.path}::${file.filename}`;
  if (targetKeys.has(key)) return 'skipped';

  const MAX_RETRIES = 3;
  let lastErr: any;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (isPaused()) return 'paused';
    try {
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
      addItem(targetIndex, {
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
      // Handle FLOOD_WAIT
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
      // Network errors — exponential backoff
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

async function runBackup(sourceGroupId: string, targetGroupIds: string[], resumeFrom: number = 0) {
  const existing = readState();
  const isResume = resumeFrom > 0 && existing?.status !== 'idle';

  const state: BackupState = isResume && existing ? {
    ...existing,
    status: 'running',
    nextAllowedAt: undefined,
  } : {
    status: 'running',
    sourceGroupId,
    targetGroupIds,
    startedAt: Date.now(),
    total: 0,
    copied: 0,
    skipped: 0,
    failed: 0,
    lastProcessedIndex: 0,
    currentFile: '',
    errors: [],
    skippedFiles: [],
    failedFiles: [],
    targets: targetGroupIds.map(id => ({ groupId: id, copied: 0, skipped: 0, failed: 0, status: 'pending' })),
  };
  state.status = 'running';
  writeState(state);

  try {
    const client = await getTelegramClient();
    const sourceIndex = await loadDiskIndex(sourceGroupId);

    const allSourceFiles: DiskIndexFileItem[] = [];
    for (const items of Object.values(sourceIndex.items)) {
      for (const item of items) {
        if (item.type === 'file' && !item.isChunked) allSourceFiles.push(item);
      }
    }

    state.total = allSourceFiles.length;
    writeState(state);

    // Load all target indexes and build key sets
    const targetData: { index: any; keys: Set<string>; progress: TargetProgress }[] = [];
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
      targetData.push({ index: idx, keys, progress });
    }
    writeState(state);

    // Process files sequentially across all targets
    for (let i = resumeFrom; i < allSourceFiles.length; i++) {
      // Check for pause signal
      if (isPaused()) {
        state.status = 'paused';
        state.lastProcessedIndex = i;
        writeState(state);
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

        const result = await uploadFileToTarget(client, file, sourceGroupId, td.progress.groupId, td.index, td.keys);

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
      await saveDiskIndex(td.index, td.progress.groupId);
      td.progress.status = 'completed';
    }

    state.status = 'completed';
    state.currentFile = '';
    writeState(state);
  } catch (err: any) {
    // Check if it's a network interruption
    const isNetwork = err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT' || err.message?.includes('network');
    state.status = isNetwork ? 'interrupted' : 'failed';
    state.errors.push(err.message);
    writeState(state);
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

    const existing = readState();

    // Resume from pause or interruption
    if (existing && (existing.status === 'paused' || existing.status === 'interrupted')) {
      if (existing.sourceGroupId === sourceGroupId &&
          JSON.stringify(existing.targetGroupIds.sort()) === JSON.stringify([...targetGroupIds].sort())) {
        runBackup(sourceGroupId, targetGroupIds, existing.lastProcessedIndex).catch(console.error);
        return NextResponse.json({ ok: true, resumed: true });
      }
    }

    if (existing?.status === 'running') {
      return NextResponse.json({ error: 'Backup already in progress' }, { status: 409 });
    }

    runBackup(sourceGroupId, targetGroupIds, 0).catch(console.error);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
