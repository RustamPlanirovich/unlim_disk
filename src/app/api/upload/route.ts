import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getTelegramClient } from "@/lib/telegram/client";
import { CustomFile } from "telegram/client/uploads";
import { Api } from "telegram";
import { addCachedMessages, invalidateMessageCache } from "@/lib/telegram/messageCache";
import { getRateLimiter } from "@/lib/upload/rateLimiter";
import { addItem } from "@/lib/diskIndex/operations";
import { dataPath } from '@/lib/paths';
import { getActiveGroupId } from "@/lib/groups/storage";
import { assertGroupCanAcceptUpload } from "@/lib/groups/limits";
import { logUploadEvent } from "@/lib/upload/uploadLog";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { getFloodWaitSeconds } from "@/lib/telegram/floodWait";
import { isUploadCancellationRequested, requestUploadCancellation } from "@/lib/upload/cancelRegistry";
import {
  getSession,
  upsertSession,
  recordChunk,
  pruneOldSessions,
  isSessionCompatible,
} from "@/lib/upload/chunkSessions";
import {
  joinValidatedPath,
  validateFilename,
  validatePath,
  ValidationError,
} from "@/lib/core/validation";
import { streamToTempFile, MAX_UPLOAD_BYTES } from "@/lib/upload/streamToTempFile";

const STATE_FILE = dataPath("backup-state.json");
const MAX_RETRIES = 4;
const RETRY_DELAYS_MS = [3000, 10000, 30000, 60000];
const UPLOAD_ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_TELEGRAM_UPLOAD_WORKERS = 4;
const MAX_TELEGRAM_UPLOAD_WORKERS = 8;
const DEFAULT_CHUNK_RATE_LIMIT_COST = 2;
const MAX_CHUNK_RATE_LIMIT_COST = 8;

function getClampedIntegerEnv(name: string, defaultValue: number, min: number, max: number): number {
  const rawValue = process.env[name];
  const parsed = rawValue ? Number(rawValue) : defaultValue;
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function getTelegramUploadWorkers(): number {
  return getClampedIntegerEnv(
    'TELEGRAM_UPLOAD_WORKERS',
    DEFAULT_TELEGRAM_UPLOAD_WORKERS,
    1,
    MAX_TELEGRAM_UPLOAD_WORKERS,
  );
}

function getChunkRateLimitCost(): number {
  return getClampedIntegerEnv(
    'TELEGRAM_UPLOAD_CHUNK_RATE_LIMIT_COST',
    DEFAULT_CHUNK_RATE_LIMIT_COST,
    1,
    MAX_CHUNK_RATE_LIMIT_COST,
  );
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error(`${label} timed out after ${timeoutMs}ms`);
      (error as Error & { code?: string }).code = 'ETIMEDOUT';
      reject(error);
    }, timeoutMs);
  });

  return Promise.race([
    promise.finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    }),
    timeoutPromise,
  ]);
}

function isRetryableUploadError(err: any): boolean {
  const message = (err?.message || String(err)).toLowerCase();
  const retryableCodes = ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EPIPE'];
  return (
    message.includes('timed out') ||
    message.includes('econnreset') ||
    message.includes('econnrefused') ||
    message.includes('enotfound') ||
    message.includes('epipe') ||
    message.includes('network error') ||
    message.includes('fetch failed') ||
    retryableCodes.includes(err?.code)
  );
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isCanceledRequest(req: Request, uploadId: string, session?: { status?: string } | null): boolean {
  return req.signal.aborted || isUploadCancellationRequested(uploadId) || session?.status === 'canceled';
}

function noteExplicitCancellation(uploadId: string, session?: { status?: string } | null): void {
  if (isUploadCancellationRequested(uploadId) || session?.status === 'canceled') {
    requestUploadCancellation(uploadId);
  }
}

function canceledUploadResponse() {
  return NextResponse.json({ error: "Upload canceled", canceled: true }, { status: 409 });
}

function isGroupStorageLimitError(error: unknown): boolean {
  return error instanceof Error && (error as Error & { code?: string }).code === 'GROUP_STORAGE_LIMIT';
}

function groupStorageLimitResponse(error: unknown) {
  const usage = error instanceof Error ? (error as Error & { usage?: unknown }).usage : undefined;
  return NextResponse.json({
    error: "В этой группе осталось меньше 20 ГБ свободного лимита. Выберите другую группу для загрузки.",
    code: 'GROUP_STORAGE_LIMIT',
    usage,
  }, { status: 409 });
}

async function deleteUploadedMessage(client: Awaited<ReturnType<typeof getTelegramClient>>, groupId: string, msgId: number): Promise<void> {
  try {
    await client.invoke(new Api.channels.DeleteMessages({ channel: groupId, id: [msgId] }));
    invalidateMessageCache();
  } catch (error) {
    logUploadEvent('error', 'Failed to delete upload message during cancellation', {
      messageId: msgId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function POST(req: Request) {
  try {
    const formData = await req.formData();
    const file = formData.get('file') as File;
    const uploadPath = validatePath((formData.get('path') as string) || '/');
    const groupId = (formData.get('groupId') as string) || getActiveGroupId();

    if (fs.existsSync(STATE_FILE)) {
      try {
        const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
        if (state.status === "running") {
          logUploadEvent('warn', 'Upload blocked because backup is running', { path: uploadPath, groupId });
          return NextResponse.json({ error: "Backup in progress — uploads are disabled" }, { status: 503 });
        }
      } catch {}
    }

    if (!file || !groupId) {
      logUploadEvent('error', 'Missing file or group ID for upload', { hasFile: Boolean(file), hasGroupId: Boolean(groupId), path: uploadPath });
      return NextResponse.json({ error: "No file or group ID provided" }, { status: 400 });
    }

    const chunkMetadataStr = formData.get('chunkMetadata') as string | null;
    const uploadToken = typeof formData.get('uploadId') === 'string'
      ? String(formData.get('uploadId')).trim()
      : '';
    let finalPath = uploadPath;
    let finalFilename: string;

    if (file.name.includes('/')) {
      const parts = file.name.split('/');
      const nestedFilename = parts.pop();
      if (!nestedFilename) {
        throw new ValidationError('Filename is required');
      }
      finalFilename = validateFilename(nestedFilename);
      finalPath = joinValidatedPath(uploadPath, parts.join('/'));
    } else {
      finalFilename = validateFilename(file.name);
    }

    // --- Chunked upload path ---
    if (chunkMetadataStr) {
      const chunkMeta = JSON.parse(chunkMetadataStr);
      const { uploadId, chunkIndex, totalChunks, originalSize, mimeType: chunkMimeType } = chunkMeta;
      const realFilename = validateFilename(String(chunkMeta.filename || finalFilename));
      const realPath = validatePath(String(chunkMeta.path || finalPath));
      const normalizedChunkIndex = Number(chunkIndex);
      const normalizedTotalChunks = Number(totalChunks);
      const normalizedOriginalSize = Number(originalSize || 0);
      const normalizedChunkSize = Number(chunkMeta.chunkSize || 0);

      if (
        !uploadId ||
        !Number.isInteger(normalizedChunkIndex) ||
        normalizedChunkIndex < 0 ||
        !Number.isInteger(normalizedTotalChunks) ||
        normalizedTotalChunks <= 0 ||
        normalizedChunkIndex >= normalizedTotalChunks ||
        (
          chunkMeta.chunkSize !== undefined &&
          (!Number.isInteger(normalizedChunkSize) || normalizedChunkSize <= 0)
        )
      ) {
        return NextResponse.json({ error: "Invalid chunkMetadata" }, { status: 400 });
      }

      try {
        assertGroupCanAcceptUpload(groupId, normalizedOriginalSize);
      } catch (error) {
        if (isGroupStorageLimitError(error)) return groupStorageLimitResponse(error);
        throw error;
      }

      if (isCanceledRequest(req, uploadId)) {
        noteExplicitCancellation(uploadId);
        return canceledUploadResponse();
      }

      // Idempotency: if this chunk was already uploaded, return its message id
      let session = getSession(uploadId);
      if (session?.status === 'canceled') {
        noteExplicitCancellation(uploadId, session);
        return canceledUploadResponse();
      }
      if (session && !isSessionCompatible(session, {
        filename: realFilename,
        path: realPath,
        originalSize: normalizedOriginalSize,
        totalChunks: normalizedTotalChunks,
        ...(normalizedChunkSize > 0 ? { chunkSize: normalizedChunkSize } : {}),
      })) {
        logUploadEvent('warn', 'Rejected incompatible chunk upload session', {
          filename: realFilename,
          path: realPath,
          uploadId,
          chunkIndex: normalizedChunkIndex,
          sessionTotalChunks: session.totalChunks,
          requestedTotalChunks: normalizedTotalChunks,
          sessionOriginalSize: session.originalSize,
          requestedOriginalSize: normalizedOriginalSize,
          sessionChunkSize: session.chunkSize,
          requestedChunkSize: normalizedChunkSize || undefined,
        });
        return NextResponse.json(
          { error: "Upload session uses a different chunk layout. Restart this file upload." },
          { status: 409 }
        );
      }
      if (session?.chunkMessageIds[normalizedChunkIndex] !== undefined) {
        if (isCanceledRequest(req, uploadId, session)) {
          noteExplicitCancellation(uploadId, session);
          return canceledUploadResponse();
        }
        return NextResponse.json({
          success: true,
          chunkIndex: normalizedChunkIndex,
          messageId: session.chunkMessageIds[normalizedChunkIndex],
          receivedChunks: Object.keys(session.chunkMessageIds).length,
          totalChunks: normalizedTotalChunks,
        });
      }

      // Create session on first chunk
      if (!session) {
        pruneOldSessions();
        session = {
          uploadId,
          filename: realFilename,
          path: realPath,
          mimeType: chunkMimeType || 'application/octet-stream',
          originalSize: normalizedOriginalSize,
          totalChunks: normalizedTotalChunks,
          ...(normalizedChunkSize > 0 ? { chunkSize: normalizedChunkSize } : {}),
          chunkMessageIds: {},
          status: 'uploading',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        upsertSession(session);
      }

      if (isCanceledRequest(req, uploadId, session)) {
        noteExplicitCancellation(uploadId, session);
        return canceledUploadResponse();
      }

      // Enforce size limit early via Content-Length header when available
      const contentLength = req.headers.get('content-length');
      if (contentLength && parseInt(contentLength) > MAX_UPLOAD_BYTES) {
        return NextResponse.json({ error: "File exceeds the maximum allowed size" }, { status: 413 });
      }

      // Stream the chunk to a temp file — no full-buffer in memory
      let tempResult: Awaited<ReturnType<typeof streamToTempFile>> | null = null;
      try {
        tempResult = await streamToTempFile(file.stream());
      } catch (err: any) {
        logUploadEvent('error', 'Failed to stream chunk to temp file', { filename: realFilename, path: realPath, chunkIndex: normalizedChunkIndex, message: err?.message });
        return NextResponse.json({ error: err?.message || 'Failed to buffer chunk' }, { status: 413 });
      }

      const { tmpPath: chunkTmpPath, size: chunkSize, cleanup: cleanupChunk } = tempResult;

      if (isCanceledRequest(req, uploadId, session)) {
        cleanupChunk();
        noteExplicitCancellation(uploadId, session);
        return canceledUploadResponse();
      }

      if (chunkSize === 0) {
        cleanupChunk();
        logUploadEvent('error', 'Rejected empty chunk', { filename: realFilename, path: realPath, chunkIndex: normalizedChunkIndex });
        return NextResponse.json({ error: "Chunk is empty (0 bytes)" }, { status: 400 });
      }

      const metadataStr = JSON.stringify({
        filename: realFilename,
        path: realPath,
        uploadId,
        chunkIndex: normalizedChunkIndex,
        totalChunks: normalizedTotalChunks,
        originalSize: normalizedOriginalSize,
        mimeType: chunkMimeType || 'application/octet-stream',
        ...(normalizedChunkSize > 0 ? { chunkSize: normalizedChunkSize } : {}),
      });

      // Use filePath so the telegram library slices the file from disk in parts
      const customFile = new CustomFile(file.name, chunkSize, chunkTmpPath);
      const rateLimiter = getRateLimiter();
      const uploadWorkers = getTelegramUploadWorkers();

      let lastError: any;
      try {
        await rateLimiter.waitForToken(chunkSize / (1024 * 1024), { maxCost: getChunkRateLimitCost() });

        if (isCanceledRequest(req, uploadId, session)) {
          noteExplicitCancellation(uploadId, session);
          return canceledUploadResponse();
        }

        for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
          if (isCanceledRequest(req, uploadId, session)) {
            noteExplicitCancellation(uploadId, session);
            return canceledUploadResponse();
          }
          try {
            const client = await getTelegramClient();
            const fileHandle = await withTimeout(
              client.uploadFile({ file: customFile, workers: uploadWorkers }),
              UPLOAD_ATTEMPT_TIMEOUT_MS,
              'File upload'
            );

            if (isCanceledRequest(req, uploadId, session)) {
              noteExplicitCancellation(uploadId, session);
              return canceledUploadResponse();
            }

            const sentMessage = await withTimeout(
              client.sendFile(groupId, {
                file: fileHandle,
                caption: metadataStr,
                forceDocument: true,
                attributes: [new Api.DocumentAttributeFilename({ fileName: realFilename })],
              }),
              UPLOAD_ATTEMPT_TIMEOUT_MS,
              'Telegram send'
            );

            if (sentMessage) {
              const msgId = (sentMessage as any).id as number;
              if (isCanceledRequest(req, uploadId, session)) {
                noteExplicitCancellation(uploadId, session);
                await deleteUploadedMessage(client, groupId, msgId);
                return canceledUploadResponse();
              }

              const updated = recordChunk(uploadId, normalizedChunkIndex, msgId);
              if (!updated || isCanceledRequest(req, uploadId, updated)) {
                noteExplicitCancellation(uploadId, updated);
                await deleteUploadedMessage(client, groupId, msgId);
                return canceledUploadResponse();
              }
              addCachedMessages([sentMessage as any]);
              const receivedChunks = updated ? Object.keys(updated.chunkMessageIds).length : normalizedChunkIndex + 1;
              return NextResponse.json({ success: true, chunkIndex: normalizedChunkIndex, messageId: msgId, receivedChunks, totalChunks: normalizedTotalChunks });
            }

            return NextResponse.json({ error: 'No message returned' }, { status: 500 });
          } catch (err: any) {
            lastError = err;
            logUploadEvent('error', 'Chunk upload attempt failed', {
              filename: realFilename, path: realPath, chunkIndex: normalizedChunkIndex, attempt,
              message: err instanceof Error ? err.message : String(err),
            });
            if (isCanceledRequest(req, uploadId, session)) {
              noteExplicitCancellation(uploadId, session);
              return canceledUploadResponse();
            }
            const floodWaitSeconds = getFloodWaitSeconds(err);
            if (floodWaitSeconds !== null) {
              const waitSeconds = floodWaitSeconds;
              rateLimiter.applyBackoff(waitSeconds);
              await sleep(waitSeconds * 1000);
              continue;
            }
            if (attempt < MAX_RETRIES) await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 60000);
          }
        }
      } finally {
        cleanupChunk();
      }

      logUploadEvent('error', 'Chunk upload failed permanently', {
        filename: realFilename, path: realPath, chunkIndex: normalizedChunkIndex,
        message: lastError?.message || String(lastError),
      });
      return NextResponse.json({ error: lastError?.message || 'Chunk upload failed' }, { status: 500 });
    }

    // --- Regular (non-chunked) upload path ---
    let metadataStr = JSON.stringify({ filename: finalFilename, path: finalPath });
    const directUploadId = uploadToken || undefined;

    if (directUploadId && isCanceledRequest(req, directUploadId)) {
      noteExplicitCancellation(directUploadId);
      return canceledUploadResponse();
    }

    try {
      assertGroupCanAcceptUpload(groupId, file.size);
    } catch (error) {
      if (isGroupStorageLimitError(error)) return groupStorageLimitResponse(error);
      throw error;
    }

    // Enforce size limit early via Content-Length header when available
    const contentLength = req.headers.get('content-length');
    if (contentLength && parseInt(contentLength) > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: "File exceeds the maximum allowed size" }, { status: 413 });
    }

    // Stream to a temp file — no full-buffer in memory
    let tempResult: Awaited<ReturnType<typeof streamToTempFile>> | null = null;
    try {
      tempResult = await streamToTempFile(file.stream());
    } catch (err: any) {
      logUploadEvent('error', 'Failed to stream file to temp file', { filename: finalFilename, path: finalPath, message: err?.message });
      return NextResponse.json({ error: err?.message || 'Failed to buffer file' }, { status: 413 });
    }

    const { tmpPath: fileTmpPath, size: fileSize, cleanup: cleanupFile } = tempResult;

    if (directUploadId && isCanceledRequest(req, directUploadId)) {
      cleanupFile();
      noteExplicitCancellation(directUploadId);
      return canceledUploadResponse();
    }

    if (fileSize === 0) {
      cleanupFile();
      logUploadEvent('error', 'Rejected empty upload', { filename: finalFilename, path: finalPath });
      return NextResponse.json({ error: "File is empty (0 bytes)" }, { status: 400 });
    }

    // Use filePath so the telegram library slices the file from disk in parts
    const customFile = new CustomFile(file.name, fileSize, fileTmpPath);
    const rateLimiter = getRateLimiter();
    const uploadWorkers = getTelegramUploadWorkers();

    let lastError: any;
    try {
      await rateLimiter.waitForToken(fileSize / (1024 * 1024));

      if (directUploadId && isCanceledRequest(req, directUploadId)) {
        noteExplicitCancellation(directUploadId);
        return canceledUploadResponse();
      }

      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        if (directUploadId && isCanceledRequest(req, directUploadId)) {
          noteExplicitCancellation(directUploadId);
          return canceledUploadResponse();
        }
        try {
          const client = await getTelegramClient();
          const fileHandle = await withTimeout(
            client.uploadFile({ file: customFile, workers: uploadWorkers }),
            UPLOAD_ATTEMPT_TIMEOUT_MS,
            'File upload'
          );

          if (directUploadId && isCanceledRequest(req, directUploadId)) {
            noteExplicitCancellation(directUploadId);
            return canceledUploadResponse();
          }

          const sentMessage = await withTimeout(
            client.sendFile(groupId, {
              file: fileHandle,
              caption: metadataStr,
              forceDocument: true,
              attributes: [new Api.DocumentAttributeFilename({ fileName: finalFilename })],
            }),
            UPLOAD_ATTEMPT_TIMEOUT_MS,
            'Telegram send'
          );

          if (sentMessage) {
            const msgId = (sentMessage as any).id as number;
            if ((directUploadId && isCanceledRequest(req, directUploadId)) || req.signal.aborted) {
              if (directUploadId) noteExplicitCancellation(directUploadId);
              await deleteUploadedMessage(client, groupId, msgId);
              return canceledUploadResponse();
            }

            addCachedMessages([sentMessage as any]);
            notifyUploadCreated(finalFilename, finalPath, 'upload').catch(() => {});
            const doc = (sentMessage as any).media?.document;
            const size = parseInt(doc?.size || '0');
            const mimeType = doc?.mimeType || 'application/octet-stream';
            const item = {
              id: msgId,
              type: 'file' as const,
              filename: finalFilename,
              path: finalPath,
              size,
              mimeType,
              date: (sentMessage as any).date,
            };
            let indexedItem: typeof item | undefined;
            try {
              addItem(groupId, item);
              indexedItem = item;
            } catch (indexErr: any) {
              logUploadEvent('error', 'Failed to index uploaded file', {
                filename: finalFilename,
                message: indexErr?.message || String(indexErr),
              });
            }

            return NextResponse.json({ success: true, item: indexedItem });
          }

          return NextResponse.json({ success: true });
        } catch (err: any) {
          lastError = err;
          logUploadEvent('error', 'Upload attempt failed', {
            filename: finalFilename, path: finalPath, attempt,
            message: err instanceof Error ? err.message : String(err),
          });
          if (directUploadId && isCanceledRequest(req, directUploadId)) {
            noteExplicitCancellation(directUploadId);
            return canceledUploadResponse();
          }
          const floodWaitSeconds = getFloodWaitSeconds(err);
          if (floodWaitSeconds !== null) {
            const waitSeconds = floodWaitSeconds;
            logUploadEvent('warn', 'Upload flood wait', { filename: finalFilename, path: finalPath, attempt, waitSeconds });
            rateLimiter.applyBackoff(waitSeconds);
            await sleep(waitSeconds * 1000);
            continue;
          }
          if (attempt < MAX_RETRIES) await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 60000);
        }
      }
    } finally {
      cleanupFile();
    }

    logUploadEvent('error', 'Upload failed permanently', {
      filename: finalFilename, path: finalPath,
      message: lastError?.message || String(lastError),
    });
    return NextResponse.json({ error: lastError?.message || 'Upload failed' }, { status: 500 });
  } catch (error: any) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    logUploadEvent('error', 'Upload route crashed', { message: error?.message || String(error) });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
