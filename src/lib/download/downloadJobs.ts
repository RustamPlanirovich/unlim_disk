import fs from 'fs';
import os from 'os';
import path from 'path';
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
  resumePaused?: Array<() => void> | undefined;
  completedChunks: number;
  downloadBackoffUntil?: number | undefined;
};

const logger = createLogger('DownloadJobs');
// GramJS clamps upload.getFile requests to 512 KB, so larger values only make
// progress math wrong. Extra throughput comes from bounded segment parallelism.
const DOWNLOAD_REQUEST_SIZE = 512 * 1024;
const DEFAULT_DOWNLOAD_CONCURRENCY = 3;
const MAX_DOWNLOAD_CONCURRENCY = 6;
const SEGMENT_MAX_RETRIES = 6;
const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000, 60000];
const DONE_JOB_TTL_MS = 60 * 60 * 1000;

const jobs = new Map<string, InternalDownloadJob>();

interface DownloadSegment {
  message: any;
  start: number;
  size: number;
}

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
  return path.join(/* turbopackIgnore: true */ os.homedir(), 'Downloads');
}

function uniqueDestinationPath(downloadDir: string, filename: string): string {
  const ext = path.extname(filename);
  const base = ext ? filename.slice(0, -ext.length) : filename;
  let candidate = path.join(/* turbopackIgnore: true */ downloadDir, filename);

  for (let i = 1; fs.existsSync(/* turbopackIgnore: true */ candidate); i++) {
    candidate = path.join(/* turbopackIgnore: true */ downloadDir, `${base} (${i})${ext}`);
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

function getDownloadConcurrency(): number {
  const rawValue = process.env['TELEGRAM_DOWNLOAD_CONCURRENCY'] || process.env['DOWNLOAD_CONCURRENCY'];
  const parsed = rawValue ? Number(rawValue) : DEFAULT_DOWNLOAD_CONCURRENCY;
  if (!Number.isFinite(parsed)) return DEFAULT_DOWNLOAD_CONCURRENCY;
  return Math.max(1, Math.min(MAX_DOWNLOAD_CONCURRENCY, Math.floor(parsed)));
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

function resolvePausedWaiters(job: InternalDownloadJob): void {
  const waiters = job.resumePaused;
  job.resumePaused = undefined;
  waiters?.forEach(resolve => resolve());
}

async function waitIfPaused(job: InternalDownloadJob): Promise<void> {
  while (job.status === 'paused') {
    throwIfCancelled(job);
    await new Promise<void>(resolve => {
      if (!job.resumePaused) job.resumePaused = [];
      job.resumePaused.push(resolve);
    });
  }
  throwIfCancelled(job);
}

async function sleepWithControls(job: InternalDownloadJob, delayMs: number): Promise<void> {
  const deadline = now() + delayMs;
  while (now() < deadline) {
    await waitIfPaused(job);
    throwIfCancelled(job);
    await new Promise(resolve => setTimeout(resolve, Math.min(1000, Math.max(deadline - now(), 0))));
  }
}

async function waitForDownloadBackoff(job: InternalDownloadJob): Promise<void> {
  while (job.downloadBackoffUntil && job.downloadBackoffUntil > now()) {
    const remainingMs = job.downloadBackoffUntil - now();
    updateJob(job, {
      status: 'downloading',
      phaseLabel: `Telegram просит подождать ${Math.ceil(remainingMs / 1000)}с`,
    });
    await sleepWithControls(job, Math.min(remainingMs, 1000));
  }
}

function getFloodWaitMs(error: unknown): number | null {
  const err = error as { seconds?: unknown; errorMessage?: unknown; message?: unknown } | null;
  const seconds = Number(err?.seconds);
  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds * 1000;
  }

  const text = `${String(err?.errorMessage ?? '')} ${String(err?.message ?? '')}`;
  const match = /FLOOD(?:_PREMIUM)?_WAIT_?(\d+)?/i.exec(text);
  if (!match) return null;

  const matchedSeconds = Number(match[1]);
  return Number.isFinite(matchedSeconds) && matchedSeconds > 0
    ? matchedSeconds * 1000
    : 60_000;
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

function buildDownloadSegments(messages: any[], totalSize: number): DownloadSegment[] {
  const segments: DownloadSegment[] = [];
  let cursor = 0;

  for (const message of messages) {
    if (totalSize > 0 && cursor >= totalSize) break;
    const size = getMessageSize(message);
    if (size <= 0) continue;
    segments.push({ message, start: cursor, size });
    cursor += size;
  }

  return segments;
}

async function downloadSegment(
  job: InternalDownloadJob,
  fileHandle: fs.promises.FileHandle,
  segment: DownloadSegment,
  segmentIndex: number,
  segmentCount: number,
  concurrency: number,
): Promise<void> {
  const segmentSize = segment.size;
  const remainingTotal = job.totalSize > 0 ? job.totalSize - segment.start : segmentSize;
  const bytesToRead = Math.min(segmentSize, Math.max(remainingTotal, 0));
  let sentFromSegment = 0;
  let nextRetryDelayMs = 0;

  if (bytesToRead <= 0) return;

  updateJob(job, {
    status: 'downloading',
    currentChunk: Math.max(job.completedChunks, 1),
    totalChunks: segmentCount,
    phaseLabel: concurrency > 1
      ? `Скачиваем до ${concurrency} чанков параллельно`
      : `Скачиваем чанк ${segmentIndex + 1} из ${segmentCount}`,
  });

  for (let attempt = 0; attempt < SEGMENT_MAX_RETRIES; attempt++) {
    await waitIfPaused(job);
    await waitForDownloadBackoff(job);

    if (nextRetryDelayMs > 0) {
      updateJob(job, {
        phaseLabel: `Повтор чанка ${segmentIndex + 1} через ${Math.ceil(nextRetryDelayMs / 1000)}с`,
      });
      await sleepWithControls(job, nextRetryDelayMs);
      await waitIfPaused(job);
      await waitForDownloadBackoff(job);
      updateJob(job, {
        phaseLabel: concurrency > 1
          ? `Скачиваем до ${concurrency} чанков параллельно`
          : `Скачиваем чанк ${segmentIndex + 1} из ${segmentCount}`,
      });
      nextRetryDelayMs = 0;
    }

    try {
      const client = await getTelegramClient();
      for await (const chunk of client.iterDownload({
        file: segment.message.media,
        offset: bigInt(sentFromSegment),
        requestSize: DOWNLOAD_REQUEST_SIZE,
        limit: Math.ceil((bytesToRead - sentFromSegment) / DOWNLOAD_REQUEST_SIZE),
        fileSize: bigInt(segmentSize),
      })) {
        await waitIfPaused(job);
        await waitForDownloadBackoff(job);

        const remainingInSegment = bytesToRead - sentFromSegment;
        if (remainingInSegment <= 0) break;

        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const writeLength = Math.min(buffer.byteLength, remainingInSegment);
        if (writeLength <= 0) break;

        await fileHandle.write(buffer, 0, writeLength, segment.start + sentFromSegment);
        sentFromSegment += writeLength;

        const elapsedSec = Math.max((now() - job.startedAt) / 1000, 0.001);
        const nextDownloadedBytes = job.totalSize > 0
          ? Math.min(job.totalSize, job.downloadedBytes + writeLength)
          : job.downloadedBytes + writeLength;
        updateJob(job, {
          downloadedBytes: nextDownloadedBytes,
          speedBps: nextDownloadedBytes / elapsedSec,
          phaseLabel: concurrency > 1
            ? `Скачиваем до ${concurrency} чанков параллельно`
            : `Скачиваем чанк ${segmentIndex + 1} из ${segmentCount}`,
        });

        if (sentFromSegment >= bytesToRead) break;
      }

      if (sentFromSegment >= bytesToRead) {
        job.completedChunks += 1;
        updateJob(job, {
          currentChunk: Math.min(job.completedChunks, segmentCount),
          phaseLabel: concurrency > 1
            ? `Готово чанков: ${job.completedChunks} из ${segmentCount}`
            : `Скачиваем чанк ${Math.min(segmentIndex + 2, segmentCount)} из ${segmentCount}`,
        });
        return;
      }
      throw new Error(`Segment ${segmentIndex + 1} ended early`);
    } catch (error) {
      const floodWaitMs = getFloodWaitMs(error);
      if (floodWaitMs) {
        job.downloadBackoffUntil = Math.max(job.downloadBackoffUntil ?? 0, now() + floodWaitMs);
        nextRetryDelayMs = 0;
        logger.warn('Telegram flood wait during download', {
          jobId: job.id,
          segmentIndex,
          attempt: attempt + 1,
          waitSeconds: Math.ceil(floodWaitMs / 1000),
        });
      } else {
        nextRetryDelayMs = RETRY_DELAYS_MS[attempt] ?? 60000;
      }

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

async function downloadSegments(
  job: InternalDownloadJob,
  fileHandle: fs.promises.FileHandle,
  segments: DownloadSegment[],
): Promise<void> {
  const concurrency = Math.min(getDownloadConcurrency(), segments.length);
  let nextSegmentIndex = 0;
  let failure: unknown = null;

  updateJob(job, {
    status: 'downloading',
    currentChunk: segments.length > 1 ? 1 : 0,
    totalChunks: segments.length,
    phaseLabel: concurrency > 1
      ? `Скачиваем до ${concurrency} чанков параллельно`
      : 'Начинаем скачивание в Загрузки...',
  });

  async function worker(): Promise<void> {
    while (!failure) {
      await waitIfPaused(job);
      await waitForDownloadBackoff(job);

      const segmentIndex = nextSegmentIndex;
      nextSegmentIndex += 1;
      if (segmentIndex >= segments.length) return;

      const segment = segments[segmentIndex];
      if (!segment?.message?.media) {
        failure = new Error(`Chunk ${segmentIndex + 1} has no media`);
        return;
      }

      try {
        await downloadSegment(job, fileHandle, segment, segmentIndex, segments.length, concurrency);
      } catch (error) {
        failure = error;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (failure) throw failure;
}

async function runDownloadJob(job: InternalDownloadJob): Promise<void> {
  let fileHandle: fs.promises.FileHandle | null = null;

  try {
    updateJob(job, { status: 'preparing', phaseLabel: 'Получаем список чанков...' });

    const messages = await fetchOrderedMessages(job.groupId, job.targetIds);
    if (messages.length === 0) {
      throw new Error('Telegram messages not found');
    }

    const totalSize = getTotalSize(messages, job.totalSize);
    const segments = buildDownloadSegments(messages, totalSize);
    if (segments.length === 0) {
      throw new Error('No downloadable chunks found');
    }

    const downloadDir = getDownloadsDir();
    fs.mkdirSync(/* turbopackIgnore: true */ downloadDir, { recursive: true });
    const filename = sanitizeDownloadFilename(job.filename);
    const tempPath = path.join(/* turbopackIgnore: true */ downloadDir, `.${filename}.${job.id}.udownload`);
    const destinationPath = uniqueDestinationPath(downloadDir, filename);
    job.tempPath = tempPath;

    updateJob(job, {
      filename,
      totalSize,
      totalChunks: segments.length,
      destinationPath,
      phaseLabel: 'Начинаем скачивание в Загрузки...',
    });

    fileHandle = await fs.promises.open(/* turbopackIgnore: true */ tempPath, 'w');
    if (totalSize > 0) {
      await fileHandle.truncate(totalSize);
    }

    await downloadSegments(job, fileHandle, segments);

    await fileHandle.close();
    fileHandle = null;

    if (job.totalSize > 0 && job.downloadedBytes < job.totalSize) {
      throw new Error(`Downloaded ${job.downloadedBytes} of ${job.totalSize} bytes`);
    }

    updateJob(job, { status: 'assembling', phaseLabel: 'Склеиваем и сохраняем файл в Загрузки...' });
    fs.renameSync(
      /* turbopackIgnore: true */ tempPath,
      /* turbopackIgnore: true */ destinationPath,
    );

    updateJob(job, {
      status: 'done',
      downloadedBytes: totalSize,
      currentChunk: segments.length,
      totalChunks: segments.length,
      phaseLabel: 'Файл сохранен в Загрузки',
      destinationPath,
    });
  } catch (error) {
    if (fileHandle) {
      try { await fileHandle.close(); } catch {}
    }

    if (job.tempPath) {
      try { fs.unlinkSync(/* turbopackIgnore: true */ job.tempPath); } catch {}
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
    completedChunks: 0,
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
      resolvePausedWaiters(job);
    }
    return snapshot(job);
  }

  job.abortController.abort();
  resolvePausedWaiters(job);
  updateJob(job, { status: 'cancelled', phaseLabel: 'Скачивание отменено' });
  return snapshot(job);
}
