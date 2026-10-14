import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getTelegramClient, withTelegramSession } from "@/lib/telegram/client";
import { CustomFile } from "@/lib/telegram/gramjs";
import { Api } from "telegram";
import { getRateLimiter } from "@/lib/upload/rateLimiter";
import { addItem } from "@/lib/diskIndex/operations";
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
import { isInsidePath } from "@/lib/userspace/paths";
import { QuotaError, releaseQuota, reserveQuota } from "@/lib/userspace/quota";
import { handleApiError } from "@/lib/api-error";
import { readState } from "@/lib/backup/state";
import {
  findLatestResumableSession,
  getAllSessionChunkIds,
  getCompletedChunkIds,
  getSessionExpectedTotalChunks,
  markSessionCompleted,
  markSessionFailed,
  updateSessionTotalChunks,
} from "@/lib/upload/chunkSessions";

/**
 * The upload engine, shared by the shared-space route and the personal one.
 *
 * It lives here rather than in a route because there are now two callers and
 * this is the part that must not be duplicated: the retry ladder, the flood-wait
 * backoff, the chunk session bookkeeping and the cancellation checks threaded
 * between every await. A copy of it would drift from the original at the first
 * fix applied to one of them.
 *
 * Everything that differs between the two callers is in `UploadScope`, and an
 * empty scope reproduces the original shared-space behaviour exactly.
 */
export interface UploadScope {
  /**
   * Recorded on the row and in the message JSON, and charged against this
   * user's quota. Absent means the shared space.
   */
  owner?: string | undefined;
  /**
   * The group to upload into. Absent lets the request choose, which is what the
   * admin drive does; a personal upload passes the group its owner is pinned to
   * so that the request cannot aim files at another group.
   */
  groupId?: string | undefined;
  /** Every resolved path must be at or below this one. Absent means anywhere. */
  confineToPath?: string | undefined;
}

function outsideScopeResponse() {
  return NextResponse.json({ error: "Path is outside your personal folder" }, { status: 400 });
}

function quotaExceededResponse(error: QuotaError) {
  return NextResponse.json({
    error: "Personal storage limit reached. Free up space or ask for a larger quota.",
    code: error.code,
    quota: error.snapshot,
  }, { status: 409 });
}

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

/**
 * The index write that turns a sent message into a file, with a couple of
 * retries: by this point the bytes are in Telegram, and a transient database
 * error is a poor reason to strand them there.
 */
async function addItemWithRetry(...args: Parameters<typeof addItem>): Promise<void> {
  const delays = [500, 2000];
  for (let attempt = 0; ; attempt++) {
    try {
      await addItem(...args);
      return;
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined) throw error;
      await sleep(delay);
    }
  }
}

async function deleteUploadedMessage(client: Awaited<ReturnType<typeof getTelegramClient>>, groupId: string, msgId: number): Promise<void> {
  try {
    await client.deleteMessages(groupId, [msgId], { revoke: true });
  } catch (error) {
    logUploadEvent('error', 'Failed to delete upload message during cancellation', {
      messageId: msgId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * True while a backup run holds the slot.
 *
 * Read from the `backup_state` row, which is where the runner has kept its
 * state for a long time now. The guard used to read data/backup-state.json, a
 * file nothing writes any more, so it never fired and uploads went through in
 * the middle of every backup that the drive page was meanwhile refusing them
 * for. An unreadable state database lets the upload through, as the old
 * `catch {}` did: the guard protects the backup's view of the group, and an
 * outage of the state database should not take uploads down with it.
 */
function isBackupRunning(): boolean {
  try {
    return readState()?.status === 'running';
  } catch {
    return false;
  }
}

/**
 * Refused while a backup runs, for both callers.
 *
 * The drive page blocks uploads for the length of a run because the run copies
 * the group from its index as it stands, and personal files live in that same
 * group and are copied by that same run (ADR 0002), on the same account pool.
 * So the personal drive is refused too, even though its page has no backup
 * banner (the backup status is admin-only): the upload UI shows this message
 * as is. 503 because it is temporary — the WebDAV bridge relays exactly that
 * to its client as "retry later".
 *
 * The "too many files without a backup" limit is not enforced here. It is a
 * nudge to the admin, computed on the page from a per-disk index count; a plain
 * user could not act on it, and counting on every chunk would cost a query the
 * size of the disk.
 */
function backupRunningResponse() {
  return NextResponse.json(
    { error: "Идёт резервное копирование — загрузка недоступна до его завершения", code: 'BACKUP_RUNNING' },
    { status: 503 },
  );
}

export async function runUpload(req: Request, scope: UploadScope = {}): Promise<Response> {
  try {
    // Before the body is parsed: a refused request should not cost a read of
    // its whole multipart payload first.
    if (isBackupRunning()) {
      logUploadEvent('warn', 'Upload blocked because backup is running', {
        groupId: scope.groupId ?? null,
        owner: scope.owner ?? null,
      });
      return backupRunningResponse();
    }

    const formData = await req.formData();
    const file = formData.get('file') as File;
    const uploadPath = validatePath((formData.get('path') as string) || scope.confineToPath || '/');
    const groupId = scope.groupId ?? ((formData.get('groupId') as string) || getActiveGroupId());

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

    // The confinement is checked after the path has been normalised, never
    // before: a raw `..` has to be resolved away first or the comparison is
    // being made against a string that is not the path that will be written.
    if (scope.confineToPath !== undefined && !isInsidePath(finalPath, scope.confineToPath)) {
      return outsideScopeResponse();
    }

    // --- Chunked upload path ---
    if (chunkMetadataStr) {
      const chunkMeta = JSON.parse(chunkMetadataStr);
      const { uploadId, chunkIndex, totalChunks, originalSize, mimeType: chunkMimeType } = chunkMeta;
      const realFilename = validateFilename(String(chunkMeta.filename || finalFilename));
      const realPath = validatePath(String(chunkMeta.path || finalPath));
      const chunkFingerprint = typeof chunkMeta.fingerprint === 'string' && chunkMeta.fingerprint !== ''
        ? chunkMeta.fingerprint.slice(0, 64)
        : undefined;
      // chunkMetadata carries its own path, so the check above does not cover it.
      if (scope.confineToPath !== undefined && !isInsidePath(realPath, scope.confineToPath)) {
        return outsideScopeResponse();
      }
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
        await assertGroupCanAcceptUpload(groupId, normalizedOriginalSize);
      } catch (error) {
        if (isGroupStorageLimitError(error)) return groupStorageLimitResponse(error);
        throw error;
      }

      // Charged once per upload, on the declared total, and refreshed by every
      // chunk after the first. Charging per chunk would count the file as many
      // times as it has parts; not charging until the end would let any number
      // of parallel uploads each pass a check that cannot see the others.
      if (scope.owner !== undefined) {
        try {
          await reserveQuota(scope.owner, String(uploadId), normalizedOriginalSize);
        } catch (error) {
          if (error instanceof QuotaError) return quotaExceededResponse(error);
          throw error;
        }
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
          ...(chunkFingerprint !== undefined ? { fingerprint: chunkFingerprint } : {}),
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
        // Ownership has to live in the message too, not only in the index: a
        // full rebuild reads these captions back and would otherwise turn every
        // personal file into a shared one.
        ...(scope.owner !== undefined ? { owner: scope.owner } : {}),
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
            // Upload and send on one account — see withTelegramSession. Null
            // when the request was cancelled between the two steps.
            const sentMessage = await withTelegramSession(async telegram => {
              const fileHandle = await withTimeout(
                telegram.uploadFile({ file: customFile, workers: uploadWorkers }),
                UPLOAD_ATTEMPT_TIMEOUT_MS,
                'File upload'
              );
              if (isCanceledRequest(req, uploadId, session)) return null;
              return withTimeout(
                telegram.sendFile(groupId, {
                  file: fileHandle,
                  caption: metadataStr,
                  forceDocument: true,
                  attributes: [new Api.DocumentAttributeFilename({ fileName: realFilename })],
                }),
                UPLOAD_ATTEMPT_TIMEOUT_MS,
                'Telegram send'
              );
            }, 'chunk upload');

            if (sentMessage === null) {
              noteExplicitCancellation(uploadId, session);
              return canceledUploadResponse();
            }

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
    let metadataStr = JSON.stringify({
      filename: finalFilename,
      path: finalPath,
      ...(scope.owner !== undefined ? { owner: scope.owner } : {}),
    });
    const directUploadId = uploadToken || undefined;
    // A single-request upload need not carry an id, but the quota still has to
    // be able to name what it is holding room for, so one is made up when the
    // client did not send one.
    const quotaReservationId = directUploadId ?? `direct-${randomUUID()}`;
    let reservationCommitted = false;

    if (directUploadId && isCanceledRequest(req, directUploadId)) {
      noteExplicitCancellation(directUploadId);
      return canceledUploadResponse();
    }

    try {
      await assertGroupCanAcceptUpload(groupId, file.size);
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

    // Claimed here rather than at the top of the request, for two reasons. The
    // size is now the number of bytes actually received instead of the one the
    // client declared, and from this point the only way out is the loop below,
    // whose `finally` gives the room back. Reserving earlier left every early
    // return — cancelled, empty file, oversized — holding space until the
    // reservation's deadline.
    if (scope.owner !== undefined) {
      try {
        await reserveQuota(scope.owner, quotaReservationId, fileSize);
      } catch (error) {
        cleanupFile();
        if (error instanceof QuotaError) return quotaExceededResponse(error);
        throw error;
      }
    }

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
          // Upload and send on one account — see withTelegramSession. Null
          // when the request was cancelled between the two steps.
          const sentMessage = await withTelegramSession(async telegram => {
            const fileHandle = await withTimeout(
              telegram.uploadFile({ file: customFile, workers: uploadWorkers }),
              UPLOAD_ATTEMPT_TIMEOUT_MS,
              'File upload'
            );
            if (directUploadId !== undefined && isCanceledRequest(req, directUploadId)) return null;
            return withTimeout(
              telegram.sendFile(groupId, {
                file: fileHandle,
                caption: metadataStr,
                forceDocument: true,
                attributes: [new Api.DocumentAttributeFilename({ fileName: finalFilename })],
              }),
              UPLOAD_ATTEMPT_TIMEOUT_MS,
              'Telegram send'
            );
          }, 'direct upload');

          if (sentMessage === null) {
            if (directUploadId) noteExplicitCancellation(directUploadId);
            return canceledUploadResponse();
          }

          if (sentMessage) {
            const msgId = (sentMessage as any).id as number;
            if ((directUploadId && isCanceledRequest(req, directUploadId)) || req.signal.aborted) {
              if (directUploadId) noteExplicitCancellation(directUploadId);
              await deleteUploadedMessage(client, groupId, msgId);
              return canceledUploadResponse();
            }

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
              ...(scope.owner !== undefined ? { owner: scope.owner } : {}),
            };
            try {
              await addItemWithRetry(
                groupId,
                item,
                scope.owner !== undefined ? { releaseReservationId: quotaReservationId } : {},
              );
              if (scope.owner !== undefined) reservationCommitted = true;
            } catch (indexErr: any) {
              // All or nothing. This used to answer success with no item, leaving
              // a file that existed only in Telegram — invisible until a rebuild,
              // and uploaded again by a user who did not see it appear.
              logUploadEvent('error', 'Failed to index uploaded file; removing the message', {
                filename: finalFilename,
                message: indexErr?.message || String(indexErr),
              });
              await deleteUploadedMessage(client, groupId, msgId);
              return NextResponse.json(
                { error: 'The file could not be recorded in the index and was not kept. Please try again.' },
                { status: 500 },
              );
            }

            return NextResponse.json({ success: true, item });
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
      // Every other way out of the loop — cancelled, retried out, thrown — must
      // give the room back. The reservation has a deadline of its own, so a
      // missed release only ever delays the space rather than losing it, but a
      // user should not have to wait hours after cancelling one upload.
      if (scope.owner !== undefined && !reservationCommitted) {
        await releaseQuota(quotaReservationId).catch(() => {});
      }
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


/**
 * Turns a completed set of chunks into one file.
 *
 * Shared by both callers for the same reason as `runUpload`: the idempotency
 * rules, the recovery of chunk ids from a session whose counter drifted, and the
 * cancellation checks are the parts that must not exist twice.
 */
export async function runFinalize(req: Request, scope: UploadScope = {}): Promise<Response> {
  try {
    const { uploadId, groupId: bodyGroupId } = await req.json();
    if (!uploadId) {
      return NextResponse.json({ error: "uploadId required" }, { status: 400 });
    }

    const groupId = scope.groupId ?? (bodyGroupId || getActiveGroupId());
    const session = getSession(uploadId);

    if (!session) {
      if (isUploadCancellationRequested(uploadId)) {
        return NextResponse.json({ error: "Upload canceled", canceled: true }, { status: 409 });
      }
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Ownership proof for a personal finalize. The session records the path the
    // chunks were written to, and that path was confined to this caller's home
    // when the first chunk arrived — so a session outside it is not theirs to
    // finalise, whatever id they pass.
    if (scope.confineToPath !== undefined && !isInsidePath(session.path, scope.confineToPath)) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    if (session.status === "canceled" || isUploadCancellationRequested(uploadId)) {
      requestUploadCancellation(uploadId);
      return NextResponse.json({ error: "Upload canceled", canceled: true }, { status: 409 });
    }

    // Already finalized — idempotent
    if (session.status === "completed") {
      return NextResponse.json({ success: true, alreadyFinalized: true });
    }

    let chunkIds = getCompletedChunkIds(session);
    if (!chunkIds) {
      const recoveredChunkIds = getAllSessionChunkIds(uploadId);
      if (recoveredChunkIds.length === session.totalChunks) {
        chunkIds = recoveredChunkIds;
      } else {
        const received = recoveredChunkIds.length;
        return NextResponse.json(
          { error: "Not all chunks uploaded", received, total: session.totalChunks },
          { status: 409 }
        );
      }
    }

    const firstChunkId = chunkIds[0];
    if (firstChunkId === undefined) {
      markSessionFailed(uploadId);
      return NextResponse.json({ error: "No chunk ids found" }, { status: 500 });
    }

    if (chunkIds.length !== session.totalChunks) {
      updateSessionTotalChunks(uploadId, chunkIds.length);
      logUploadEvent("warn", "Corrected chunk session total before finalize", {
        uploadId,
        previousTotal: session.totalChunks,
        actualTotal: chunkIds.length,
      });
    }

    if (isUploadCancellationRequested(uploadId)) {
      requestUploadCancellation(uploadId);
      return NextResponse.json({ error: "Upload canceled", canceled: true }, { status: 409 });
    }

    const item = {
      id: firstChunkId,
      type: "file" as const,
      filename: session.filename,
      path: session.path,
      size: session.originalSize,
      mimeType: session.mimeType,
      date: Math.floor(Date.now() / 1000),
      isChunked: true,
      chunkIds,
      ...(scope.owner !== undefined ? { owner: scope.owner } : {}),
    };

    try {
      await assertGroupCanAcceptUpload(groupId, item.size);
      // Awaited on purpose — see the same call in `runUpload`. The reservation
      // this upload has been holding since its first chunk is dropped inside the
      // same transaction that writes the row.
      await addItemWithRetry(
        groupId,
        item,
        scope.owner !== undefined ? { releaseReservationId: String(uploadId) } : {},
      );
    } catch (indexErr) {
      if (indexErr instanceof Error && (indexErr as Error & { code?: string }).code === 'GROUP_STORAGE_LIMIT') {
        return NextResponse.json({
          error: "В этой группе осталось меньше 20 ГБ свободного лимита. Выберите другую группу для загрузки.",
          code: 'GROUP_STORAGE_LIMIT',
          usage: (indexErr as Error & { usage?: unknown }).usage,
        }, { status: 409 });
      }
      // The session stays open: every chunk is in place, and the write is an
      // upsert, so the client's retry of finalize can simply try again. Marking
      // it completed here answered every retry with "already finalized" while
      // the file was in no index at all.
      logUploadEvent("error", "Failed to index chunked upload", {
        uploadId,
        message: indexErr instanceof Error ? indexErr.message : String(indexErr),
      });
      return NextResponse.json({ error: "The upload could not be recorded in the index. Retry to finish it." }, { status: 500 });
    }

    markSessionCompleted(uploadId);
    notifyUploadCreated(session.filename, session.path, "upload").catch(() => {});
    logUploadEvent("info", "Chunked upload finalized", {
      filename: session.filename,
      path: session.path,
      uploadId,
      chunks: chunkIds.length,
    });

    return NextResponse.json({ success: true, chunkIds, item });
  } catch (error) {
    return handleApiError(error, 'upload/finalize POST');
  }
}


// ---------------------------------------------------------------------------
// Resume discovery
// ---------------------------------------------------------------------------

import type { ChunkSession } from "@/lib/upload/chunkSessions";

function parseOptionalInteger(value: string | null): number | undefined {
  if (value === null || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ValidationError("Invalid numeric session parameter");
  }
  return parsed;
}

function hasResumeSignature(expected: {
  filename?: string;
  path?: string;
  originalSize?: number;
  totalChunks?: number;
}): expected is {
  filename: string;
  path: string;
  originalSize: number;
  totalChunks: number;
  chunkSize?: number;
} {
  return expected.filename !== undefined &&
    expected.path !== undefined &&
    expected.originalSize !== undefined &&
    expected.totalChunks !== undefined;
}

function buildSessionResponse(session: ChunkSession, compatible: boolean) {
  const uploadedChunkIndexes = Object.keys(session.chunkMessageIds).map(Number);
  const totalChunks = getSessionExpectedTotalChunks(session);
  const resumable = compatible && session.status === "uploading";
  const responseCompatible = session.status === "canceled" ? false : compatible;

  return {
    exists: true,
    uploadId: session.uploadId,
    filename: session.filename,
    path: session.path,
    totalChunks,
    receivedChunks: uploadedChunkIndexes.length,
    uploadedChunkIndexes: resumable ? uploadedChunkIndexes : [],
    status: session.status,
    compatible: responseCompatible,
  };
}

export async function runSessionLookup(req: Request, scope: UploadScope = {}): Promise<Response> {
  try {
    const { searchParams } = new URL(req.url);
    const uploadId = searchParams.get("uploadId");
    const requestedFilename = searchParams.get("filename");
    const requestedPath = searchParams.get("path");
    const requestedOriginalSize = parseOptionalInteger(searchParams.get("originalSize"));
    const requestedTotalChunks = parseOptionalInteger(searchParams.get("totalChunks"));
    const requestedChunkSize = parseOptionalInteger(searchParams.get("chunkSize"));
    const requestedFingerprint = searchParams.get("fingerprint");
    if (requestedPath !== null && scope.confineToPath !== undefined
        && !isInsidePath(validatePath(requestedPath), scope.confineToPath)) {
      return NextResponse.json({ error: "Path is outside your personal folder" }, { status: 400 });
    }

    const expected = {
      ...(requestedFilename !== null ? { filename: validateFilename(requestedFilename) } : {}),
      ...(requestedPath !== null ? { path: validatePath(requestedPath) } : {}),
      ...(requestedOriginalSize !== undefined ? { originalSize: requestedOriginalSize } : {}),
      ...(requestedTotalChunks !== undefined ? { totalChunks: requestedTotalChunks } : {}),
      ...(requestedChunkSize !== undefined ? { chunkSize: requestedChunkSize } : {}),
      ...(requestedFingerprint !== null && requestedFingerprint !== '' ? { fingerprint: requestedFingerprint.slice(0, 64) } : {}),
    };

    if (!uploadId && !hasResumeSignature(expected)) {
      return NextResponse.json({ error: "uploadId or file resume signature required" }, { status: 400 });
    }

    let session = uploadId ? getSession(uploadId) : null;
    let compatible = session ? isSessionCompatible(session, expected) : false;

    if ((!session || !compatible) && hasResumeSignature(expected)) {
      const resumableSession = findLatestResumableSession(expected);
      if (resumableSession && resumableSession.uploadId !== session?.uploadId) {
        session = resumableSession;
        compatible = true;
      }
    }

    if (!session) {
      return NextResponse.json({ exists: false });
    }

    // A resumable session is looked up by filename, path and size, so a personal
    // caller could otherwise be handed the progress of somebody else's upload of
    // an identically named file. The path is the discriminator: it was confined
    // to this caller's home when the upload started.
    if (scope.confineToPath !== undefined && !isInsidePath(session.path, scope.confineToPath)) {
      return NextResponse.json({ exists: false });
    }

    return NextResponse.json(buildSessionResponse(session, compatible));
  } catch (error) {
    return handleApiError(error, 'upload/session lookup');
  }
}
