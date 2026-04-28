import fs from 'fs';
import os from 'os';
import path from 'path';
import { once } from 'events';
import bigInt from 'big-integer';
import { getTelegramClient } from '@/lib/telegram/client';
import { getActiveGroupId } from '@/lib/groups/storage';
import { getItemById } from '@/lib/diskIndex/db';
import { findLatestCompletedSessionChunkIds } from '@/lib/upload/chunkSessions';
import { createLogger } from '@/lib/logger';

export type ServerDownloadStatus =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'paused'
  | 'assembling'
  | 'done'
  | 'error'
  | 'cancelled';

export interface ServerDownloadSnapshot {
  id: string;
  itemId: number;
  groupId: string;
  filename: string;
  totalSize: number;
  downloadedBytes: number;
  currentChunk: number;
  totalChunks: number;
  status: ServerDownloadStatus;
  phaseLabel: string;
  speedBps: number;
  startedAt: number;
  updatedAt: number;
  destinationPath?: string;
  error?: string;
}

type InternalDownloadJob = ServerDownloadSnapshot & {
  targetIds: number[];
  abortController: AbortController;
  tempPath?: string | undefined;
  resumePaused?: (() => void) | undefined;
};

const logger = createLogger('DownloadJobs');
const DOWNLOAD_REQUEST_SIZE = 1024 * 1024;
const SEGMENT_MAX_RETRIES = 6;
const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000, 60000];
const DONE_JOB_TTL_MS = 60 * 60 * 1000;

const jobs = new Map<string, InternalDownloadJob>();

function now(): number {
  return Date.now();
}

function getMessageSize(message: any): number {
  return Number(message?.media?.document?.size ?? 0);
}

function getTotalSize(orderedMessages: any[], fallbackSize: number): number {
  if (fallbackSize > 0) return fallbackSize;

  const firstMessage = orderedMessages[0];
  try {
    if (firstMessage?.message) {
      const parsed = JSON.parse(firstMessage.message);
      if (parsed.originalSize) return Number(parsed.originalSize);
    }
  } catch {}

  return orderedMessages.reduce((sum, message) => sum + getMessageSize(message), 0);
}

function sanitizeDownloadFilename(filename: string): string {
  const sanitized = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return sanitized || 'download';
}

function getDownloadsDir(): string {
  return path.join(os.homedir(), 'Downloads');
}

function uniqueDestinationPath(downloadDir: string, filename: string): string {
  const ext = path.extname(filename);
  const base = ext ? filename.slice(0, -ext.length) : filename;
  let candidate = path.join(downloadDir, filename);

  for (let i = 1; fs.existsSync(candidate); i++) {
    candidate = path.join(downloadDir, `${base} (${i})${ext}`);
  }

  return candidate;
}

function snapshot(job: InternalDownloadJob): ServerDownloadSnapshot {
  const result: ServerDownloadSnapshot = {
    id: job.id,
    itemId: job.itemId,
    groupId: job.groupId,
    filename: job.filename,
    totalSize: job.totalSize,
    downloadedBytes: job.downloadedBytes,
    currentChunk: job.currentChunk,
    totalChunks: job.totalChunks,
    status: job.status,
    phaseLabel: job.phaseLabel,
    speedBps: job.speedBps,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
  };

  if (job.destinationPath) result.destinationPath = job.destinationPath;
  if (job.error) result.error = job.error;
  return result;
}

function updateJob(job: InternalDownloadJob, patch: Partial<ServerDownloadSnapshot>): void {
  Object.assign(job, patch, { updatedAt: now() });
}

function cleanupOldJobs(): void {
  const cutoff = now() - DONE_JOB_TTL_MS;
  for (const [id, job] of jobs) {
    if (
      job.updatedAt < cutoff &&
      (job.status === 'done' || job.status === 'error' || job.status === 'cancelled')
    ) {
      jobs.delete(id);
    }
  }
}

function throwIfCancelled(job: InternalDownloadJob): void {
  if (!job.abortController.signal.aborted) return;
  const error = new Error('Download cancelled');
  error.name = 'AbortError';
  throw error;
}

async function waitIfPaused(job: InternalDownloadJob): Promise<void> {
  while (job.status === 'paused') {
    throwIfCancelled(job);
    await new Promise<void>(resolve => {
      job.resumePaused = resolve;
    });
  }
  job.resumePaused = undefined;
  throwIfCancelled(job);
}

async function writeBuffer(stream: fs.WriteStream, buffer: Buffer): Promise<void> {
  if (stream.write(buffer)) return;
  await once(stream, 'drain');
}

async function closeWriteStream(stream: fs.WriteStream): Promise<void> {
  if (stream.closed) return;
  stream.end();
  await once(stream, 'close');
}

async function fetchOrderedMessages(groupId: string, targetIds: number[]): Promise<any[]> {
  const client = await getTelegramClient();
  const allMessages: any[] = [];
  const batchSize = 100;

  for (let i = 0; i < targetIds.length; i += batchSize) {
    const batchIds = targetIds.slice(i, i + batchSize);
    const batchMessages = await client.getMessages(groupId, { ids: batchIds });
    allMessages.push(...batchMessages.filter(Boolean));
  }

  const messageMap = new Map<number, any>();
  for (const message of allMessages) {
    messageMap.set(message.id, message);
  }

  return targetIds.map(targetId => messageMap.get(targetId)).filter(Boolean);
}

function getUsableMessages(messages: any[], totalSize: number): any[] {
  if (totalSize <= 0) return messages;

  const usable: any[] = [];
  let cursor = 0;
  for (const message of messages) {
    if (cursor >= totalSize) break;
    const size = getMessageSize(message);
    if (size <= 0) continue;
    usable.push(message);
    cursor += size;
  }
  return usable;
}

async function downloadSegment(
  job: InternalDownloadJob,
  stream: fs.WriteStream,
  message: any,
  segmentIndex: number,
  segmentCount: number,
): Promise<void> {
  const segmentSize = getMessageSize(message);
  const remainingTotal = job.totalSize > 0 ? job.totalSize - job.downloadedBytes : segmentSize;
  const bytesToRead = Math.min(segmentSize, remainingTotal);
  let sentFromSegment = 0;

  updateJob(job, {
    status: 'downloading',
    currentChunk: segmentIndex + 1,
    totalChunks: segmentCount,
    phaseLabel: `Скачиваем чанк ${segmentIndex + 1} из ${segmentCount}`,
  });

  for (let attempt = 0; attempt < SEGMENT_MAX_RETRIES; attempt++) {
    await waitIfPaused(job);
    if (attempt > 0) {
      const delay = RETRY_DELAYS_MS[attempt - 1] ?? 60000;
      updateJob(job, {
        phaseLabel: `Повтор чанка ${segmentIndex + 1} через ${Math.ceil(delay / 1000)}с`,
      });
      await new Promise(resolve => setTimeout(resolve, delay));
      await waitIfPaused(job);
      updateJob(job, {
        phaseLabel: `Скачиваем чанк ${segmentIndex + 1} из ${segmentCount}`,
      });
    }

    try {
      const client = await getTelegramClient();
      for await (const chunk of client.iterDownload({
        file: message.media,
        offset: bigInt(sentFromSegment),
        requestSize: DOWNLOAD_REQUEST_SIZE,
        limit: Math.ceil((bytesToRead - sentFromSegment) / DOWNLOAD_REQUEST_SIZE),
        fileSize: bigInt(segmentSize),
      })) {
        await waitIfPaused(job);

        const remainingInSegment = bytesToRead - sentFromSegment;
        const remainingInFile = job.totalSize > 0 ? job.totalSize - job.downloadedBytes : remainingInSegment;
        if (remainingInSegment <= 0 || remainingInFile <= 0) break;

        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const writeLength = Math.min(buffer.byteLength, remainingInSegment, remainingInFile);
        if (writeLength <= 0) break;

        await writeBuffer(stream, buffer.subarray(0, writeLength));
        sentFromSegment += writeLength;

        const elapsedSec = Math.max((now() - job.startedAt) / 1000, 0.001);
        updateJob(job, {
          downloadedBytes: job.downloadedBytes + writeLength,
          speedBps: (job.downloadedBytes + writeLength) / elapsedSec,
          phaseLabel: `Скачиваем чанк ${segmentIndex + 1} из ${segmentCount}`,
        });

        if (sentFromSegment >= bytesToRead) break;
      }

      if (sentFromSegment >= bytesToRead) return;
      throw new Error(`Segment ${segmentIndex + 1} ended early`);
    } catch (error) {
      logger.error('Segment download failed', {
        jobId: job.id,
        segmentIndex,
        attempt: attempt + 1,
        sentFromSegment,
        message: error instanceof Error ? error.message : String(error),
      });

      if (attempt === SEGMENT_MAX_RETRIES - 1) throw error;
    }
  }
}

async function runDownloadJob(job: InternalDownloadJob): Promise<void> {
  let stream: fs.WriteStream | null = null;

  try {
    updateJob(job, { status: 'preparing', phaseLabel: 'Получаем список чанков...' });

    const messages = await fetchOrderedMessages(job.groupId, job.targetIds);
    if (messages.length === 0) {
      throw new Error('Telegram messages not found');
    }

    const totalSize = getTotalSize(messages, job.totalSize);
    const usableMessages = getUsableMessages(messages, totalSize);
    if (usableMessages.length === 0) {
      throw new Error('No downloadable chunks found');
    }

    const downloadDir = getDownloadsDir();
    fs.mkdirSync(downloadDir, { recursive: true });
    const filename = sanitizeDownloadFilename(job.filename);
    const tempPath = path.join(downloadDir, `.${filename}.${job.id}.udownload`);
    const destinationPath = uniqueDestinationPath(downloadDir, filename);
    job.tempPath = tempPath;

    updateJob(job, {
      filename,
      totalSize,
      totalChunks: usableMessages.length,
      destinationPath,
      phaseLabel: 'Начинаем скачивание в Загрузки...',
    });

    stream = fs.createWriteStream(tempPath, { flags: 'w' });

    for (let i = 0; i < usableMessages.length; i++) {
      await waitIfPaused(job);
      const message = usableMessages[i];
      if (!message?.media) {
        throw new Error(`Chunk ${i + 1} has no media`);
      }
      await downloadSegment(job, stream, message, i, usableMessages.length);
      if (job.totalSize > 0 && job.downloadedBytes >= job.totalSize) break;
    }

    await closeWriteStream(stream);
    stream = null;

    if (job.totalSize > 0 && job.downloadedBytes < job.totalSize) {
      throw new Error(`Downloaded ${job.downloadedBytes} of ${job.totalSize} bytes`);
    }

    updateJob(job, { status: 'assembling', phaseLabel: 'Склеиваем и сохраняем файл в Загрузки...' });
    fs.renameSync(tempPath, destinationPath);

    updateJob(job, {
      status: 'done',
      downloadedBytes: totalSize,
      currentChunk: usableMessages.length,
      totalChunks: usableMessages.length,
      phaseLabel: 'Файл сохранен в Загрузки',
      destinationPath,
    });
  } catch (error) {
    if (stream) {
      stream.destroy();
    }

    if (job.tempPath) {
      try { fs.unlinkSync(job.tempPath); } catch {}
    }

    const isAbort = error instanceof Error && error.name === 'AbortError';
    const patch: Partial<ServerDownloadSnapshot> = {
      status: isAbort ? 'cancelled' : 'error',
      phaseLabel: isAbort ? 'Скачивание отменено' : 'Скачивание остановлено',
    };
    if (!isAbort) {
      patch.error = error instanceof Error ? error.message : String(error);
    }
    updateJob(job, patch);
  }
}

export function startDownloadJob(input: { itemId: number; groupId?: string }): ServerDownloadSnapshot {
  cleanupOldJobs();

  const groupId = input.groupId || getActiveGroupId();
  const item = getItemById(groupId, input.itemId);
  if (!item || item.type !== 'file') {
    throw new Error('File not found');
  }

  const recoveredChunkIds = item.isChunked
    ? findLatestCompletedSessionChunkIds(item.filename || '', item.path, item.size || 0)
    : null;
  const targetIds = item.isChunked
    ? (recoveredChunkIds?.length ? recoveredChunkIds : (item.chunkIds?.length ? item.chunkIds : [item.id]))
    : [item.id];

  if (targetIds.length === 0) {
    throw new Error('No Telegram message ids found for file');
  }

  const timestamp = now();
  const job: InternalDownloadJob = {
    id: crypto.randomUUID(),
    itemId: input.itemId,
    groupId,
    filename: item.filename || 'download',
    totalSize: item.size || 0,
    downloadedBytes: 0,
    currentChunk: 0,
    totalChunks: targetIds.length,
    status: 'queued',
    phaseLabel: 'В очереди',
    speedBps: 0,
    startedAt: timestamp,
    updatedAt: timestamp,
    targetIds,
    abortController: new AbortController(),
  };

  jobs.set(job.id, job);
  runDownloadJob(job).catch(error => {
    logger.error('Download job crashed', {
      jobId: job.id,
      message: error instanceof Error ? error.message : String(error),
    });
  });

  return snapshot(job);
}

export function getDownloadJob(id: string): ServerDownloadSnapshot | null {
  const job = jobs.get(id);
  return job ? snapshot(job) : null;
}

export function controlDownloadJob(id: string, action: 'pause' | 'resume' | 'cancel'): ServerDownloadSnapshot {
  const job = jobs.get(id);
  if (!job) {
    throw new Error('Download job not found');
  }

  if (action === 'pause') {
    if (job.status === 'downloading' || job.status === 'preparing') {
      updateJob(job, { status: 'paused', phaseLabel: 'Пауза' });
    }
    return snapshot(job);
  }

  if (action === 'resume') {
    if (job.status === 'paused') {
      updateJob(job, { status: 'downloading', phaseLabel: 'Продолжаем скачивание...' });
      job.resumePaused?.();
      job.resumePaused = undefined;
    }
    return snapshot(job);
  }

  job.abortController.abort();
  job.resumePaused?.();
  job.resumePaused = undefined;
  updateJob(job, { status: 'cancelled', phaseLabel: 'Скачивание отменено' });
  return snapshot(job);
}
