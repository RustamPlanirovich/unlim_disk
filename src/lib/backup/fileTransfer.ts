import { Api } from 'telegram';
import { CustomFile } from '@/lib/telegram/gramjs';
import { editCaptionWithAnyAccount } from '@/lib/drive/messageMetadata';
import { addItem, removeItems } from '@/lib/diskIndex/operations';
import { findBackupTargetItem } from '@/lib/diskIndex/db';
import { assertGroupCanAcceptUpload } from '@/lib/groups/limits';
import { getFloodWaitSeconds } from '@/lib/telegram/floodWait';
import { getRateLimiter } from '@/lib/upload/rateLimiter';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';
import { createLogger } from '@/lib/logger';
import { readState, writeState, isPaused } from './state';

const logger = createLogger('backup-transfer');

export async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

/**
 * Wrap a promise with a hard timeout so a hung Telegram/MTProto call can never
 * block the backup forever. On timeout it rejects with an ETIMEDOUT-flagged
 * error, which the retry logic in uploadFileToTarget treats as a transient
 * network error.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`Timed out after ${ms}ms: ${label}`) as Error & { code?: string };
      err.code = 'ETIMEDOUT';
      reject(err);
    }, ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

// Telegram operation timeouts (ms)
const META_CALL_TIMEOUT = 60_000;      // getMessages / getEntity / short calls
const FORWARD_TIMEOUT = 5 * 60_000;    // server-side forward via sendFile(file: msg)
const TRANSFER_TIMEOUT = 30 * 60_000;  // download + re-upload of a full file

async function sleepUntilOrPaused(deadline: number): Promise<'paused' | 'elapsed'> {
  while (Date.now() < deadline) {
    if (isPaused()) return 'paused';
    await sleep(Math.min(1000, deadline - Date.now()));
  }
  return isPaused() ? 'paused' : 'elapsed';
}

export function getBackupKeys(
  file: Pick<DiskIndexFileItem, 'sourceGroupId' | 'sourceMessageId' | 'size' | 'mimeType' | 'filename' | 'path' | 'isChunked' | 'chunkIds'>,
): string[] {
  const keys = new Set<string>();
  if (file.sourceGroupId && file.sourceMessageId !== undefined) {
    keys.add(`source::${file.sourceGroupId}::${file.sourceMessageId}`);
  }

  keys.add(`path-size::${file.path}::${file.filename}::${file.size}::${file.mimeType}`);
  keys.add(`path::${file.path}::${file.filename}`);

  if (file.isChunked && file.chunkIds?.length) {
    keys.add(`chunked::${file.size}::${file.mimeType}::${file.filename}::${file.chunkIds.length}`);
  } else {
    keys.add(`fallback::${file.size}::${file.mimeType}::${file.filename}`);
  }

  return [...keys];
}

export function getTargetBackupKeys(
  file: Pick<DiskIndexFileItem, 'sourceGroupId' | 'sourceMessageId' | 'size' | 'mimeType' | 'filename' | 'path' | 'isChunked' | 'chunkIds'>,
): string[] {
  if (file.sourceGroupId && file.sourceMessageId !== undefined) {
    return [`source::${file.sourceGroupId}::${file.sourceMessageId}`];
  }

  return getBackupKeys(file);
}

function cleanMetadataObject(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

// Telegram rejects a media caption longer than this with
// MEDIA_CAPTION_TOO_LONG, counted in UTF-16 code units.
const MAX_CAPTION_LENGTH = 1024;

// Caption fields a copy can live without, in the order they are given up. A
// rebuild reads filename/path/owner and the chunk fields back to reconstruct
// the drive, so those are never dropped.
const EXPENDABLE_CAPTION_FIELDS = ['coverUrl', 'tags', 'category'] as const;

/**
 * Serialize item metadata into a caption Telegram will accept.
 *
 * A source message's own caption is always short: a book's description arrives
 * later, from metadata enrichment, and lives only in the index. Copying the
 * enriched item therefore built captions the source never had, and every book
 * with a long synopsis failed to copy with MEDIA_CAPTION_TOO_LONG on every
 * run. Trimming the synopsis — and then giving up the other expendable fields —
 * costs a caption that disk.db already duplicates; not trimming costs the file.
 */
function stringifyMetadataCaption(value: Record<string, unknown>): string {
  const meta = cleanMetadataObject(value);
  let caption = JSON.stringify(meta);
  if (caption.length <= MAX_CAPTION_LENGTH) return caption;

  const description = meta['description'];
  if (typeof description === 'string' && description.length > 0) {
    // Longest prefix that still fits. JSON escaping means a character dropped
    // from the description is not always a character off the caption, so each
    // candidate has to be measured rather than computed.
    let low = 0;
    let high = description.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const probe = JSON.stringify({ ...meta, description: `${description.slice(0, mid)}\u2026` });
      if (probe.length <= MAX_CAPTION_LENGTH) low = mid;
      else high = mid - 1;
    }
    if (low > 0) meta['description'] = `${description.slice(0, low)}\u2026`;
    else delete meta['description'];
    caption = JSON.stringify(meta);
    if (caption.length <= MAX_CAPTION_LENGTH) return caption;
  }

  for (const field of EXPENDABLE_CAPTION_FIELDS) {
    if (!(field in meta)) continue;
    delete meta[field];
    caption = JSON.stringify(meta);
    if (caption.length <= MAX_CAPTION_LENGTH) return caption;
  }

  // Only structural fields are left and it still does not fit: nothing here can
  // be given up without corrupting the copy, so let Telegram refuse it and say
  // in the log why this one file is beyond saving.
  logger.warn('Caption over the limit with nothing expendable left to drop', {
    filename: meta['filename'],
    path: meta['path'],
    length: caption.length,
  });
  return caption;
}

function buildSingleFileMetadata(file: DiskIndexFileItem): string {
  return stringifyMetadataCaption(cleanMetadataObject({
    filename: file.filename,
    path: file.path,
    // Ownership travels with the copy. Without it a personal file lands in the
    // backup group as shared content: the rows there are rebuilt from these
    // captions, so promoting or restoring that group would hand every user's
    // private files to anyone with drive access.
    owner: file.owner,
    mimeType: file.mimeType,
    description: file.description,
    author: file.author,
    year: file.year,
    coverUrl: file.coverUrl,
    category: file.category,
    tags: file.tags,
    isBroken: file.isBroken,
  }));
}

function buildChunkMetadata(file: DiskIndexFileItem, uploadId: string, chunkIndex: number, totalChunks: number): string {
  return stringifyMetadataCaption(buildChunkMetadataObj(file, uploadId, chunkIndex, totalChunks));
}

function buildChunkMetadataObj(file: DiskIndexFileItem, uploadId: string, chunkIndex: number, totalChunks: number): Record<string, unknown> {
  return cleanMetadataObject({
    filename: file.filename,
    originalFilename: file.filename,
    path: file.path,
    owner: file.owner,
    uploadId,
    chunkIndex,
    totalChunks,
    originalSize: file.size,
    mimeType: file.mimeType,
    description: file.description,
    author: file.author,
    year: file.year,
    coverUrl: file.coverUrl,
    category: file.category,
    tags: file.tags,
    isBroken: file.isBroken,
  });
}

function sameArray(a?: string[], b?: string[]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function hasSameBackupMetadata(source: DiskIndexFileItem, target: DiskIndexFileItem): boolean {
  return (
    source.filename === target.filename &&
    source.path === target.path &&
    (source.description ?? '') === (target.description ?? '') &&
    (source.author ?? '') === (target.author ?? '') &&
    (source.year ?? '') === (target.year ?? '') &&
    (source.coverUrl ?? '') === (target.coverUrl ?? '') &&
    (source.category ?? '') === (target.category ?? '') &&
    Boolean(source.isBroken) === Boolean(target.isBroken) &&
    sameArray(source.tags, target.tags) &&
    (source.owner ?? '') === (target.owner ?? '')
  );
}

function withSyncedMetadata(
  target: DiskIndexFileItem,
  source: DiskIndexFileItem,
  sourceGroupId: string,
): DiskIndexFileItem {
  const synced: DiskIndexFileItem = {
    ...target,
    filename: source.filename,
    path: source.path,
    mimeType: source.mimeType,
    sourceGroupId,
    sourceMessageId: source.id,
  };

  // Taken from the source rather than left as the target's: a copy made before
  // personal storage existed has no owner, and drift sync is where it catches up.
  if (source.owner !== undefined) synced.owner = source.owner;
  else delete synced.owner;

  delete synced.description;
  delete synced.author;
  delete synced.year;
  delete synced.coverUrl;
  delete synced.category;
  delete synced.tags;
  delete synced.isBroken;

  return {
    ...synced,
    ...(source.description !== undefined ? { description: source.description } : {}),
    ...(source.author !== undefined ? { author: source.author } : {}),
    ...(source.year !== undefined ? { year: source.year } : {}),
    ...(source.coverUrl !== undefined ? { coverUrl: source.coverUrl } : {}),
    ...(source.category !== undefined ? { category: source.category } : {}),
    ...(source.tags !== undefined ? { tags: source.tags } : {}),
    ...(source.isBroken !== undefined ? { isBroken: source.isBroken } : {}),
  };
}

function applyMetadataToExistingCaption(parsed: any, source: DiskIndexFileItem, index: number, totalChunks: number): Record<string, unknown> {
  const next = { ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  next.path = source.path;
  next.description = source.description;
  next.author = source.author;
  next.year = source.year;
  next.coverUrl = source.coverUrl;
  next.category = source.category;
  next.tags = source.tags;
  next.isBroken = source.isBroken;

  if (next.uploadId || source.isChunked) {
    next.filename = typeof next.filename === 'string' ? next.filename : source.filename;
    next.originalFilename = source.filename;
    next.originalSize = source.size;
    next.mimeType = source.mimeType;
    next.chunkIndex = typeof next.chunkIndex === 'number' ? next.chunkIndex : index;
    next.totalChunks = typeof next.totalChunks === 'number' ? next.totalChunks : totalChunks;
  } else {
    next.filename = source.filename;
    next.mimeType = source.mimeType;
  }

  return cleanMetadataObject(next);
}

async function syncMetadataToTarget(
  client: any,
  source: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  target: DiskIndexFileItem,
): Promise<void> {
  const ids = target.isChunked && target.chunkIds?.length ? target.chunkIds : [target.id];
  const totalChunks = ids.length;
  const messages = await client.getMessages(targetGroupId, { ids });

  // Telegram refuses caption edits on messages older than 48h. The copy sitting
  // in the target is still the right file, so that is no reason to re-send it:
  // re-sending piled up a fresh duplicate on every run and never converged,
  // because the replacement aged past 48h as well. The index row is what the UI
  // reads, so syncing it locally is enough — the caption only matters for a
  // full rebuild from messages, and the disk.db snapshot uploaded into the
  // group covers that case.
  let captionLocked = false;

  for (let index = 0; index < messages.length; index++) {
    const msg = messages[index];
    if (!msg?.id) continue;

    let parsed: any = {};
    try {
      if (msg.message) parsed = JSON.parse(msg.message);
    } catch {}

    const nextCaption = stringifyMetadataCaption(applyMetadataToExistingCaption(parsed, source, index, totalChunks));
    if (msg.message === nextCaption) continue;

    try {
      // Whichever account authored the copy has to be the one editing it, and
      // the peer needs that account's own access hash.
      await editCaptionWithAnyAccount(targetGroupId, msg.id, nextCaption);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The row points at a message that no longer exists — the index is stale,
      // so drop it and let the caller re-upload the file for real.
      if (message.includes('MESSAGE_ID_INVALID')) {
        removeItems(targetGroupId, [target.id]);
        throw error;
      }
      if (message.includes('MESSAGE_EDIT_TIME_EXPIRED')) {
        captionLocked = true;
        break;
      }
      if (!message.includes('MESSAGE_NOT_MODIFIED')) throw error;
    }
  }

  addItem(targetGroupId, withSyncedMetadata(target, source, sourceGroupId), { skipBookSync: true });

  if (captionLocked) {
    logger.info('Caption too old to edit, metadata synced in the index only', {
      targetGroupId,
      filename: source.filename,
      path: source.path,
    });
  }
}

/**
 * Forward a single message from sourceGroupId to targetGroupId and then
 * overwrite its caption with `caption`. Returns the new message id.
 *
 * Throws on any error so the caller can fall back to the upload path.
 */
async function forwardWithCaption(
  client: any,
  sourceGroupId: string,
  targetGroupId: string,
  msgId: number,
  caption: string,
): Promise<number> {
  const messages = await withTimeout<any>(
    client.getMessages(sourceGroupId, { ids: [msgId] }),
    META_CALL_TIMEOUT,
    `getMessages ${msgId}`,
  );
  const msg = messages[0];
  if (!msg || !msg.media) throw new Error(`Message ${msgId} not found or has no media`);

  const sent = await withTimeout(
    client.sendFile(targetGroupId, {
      file: msg,
      caption: caption,
    }),
    FORWARD_TIMEOUT,
    `forward sendFile ${msgId}`,
  );

  return (sent as any).id as number;
}

/**
 * Full download → re-upload fallback for cases where forwarding is not
 * possible (e.g. the source group has restricted forwarding, or the file
 * requires chunked handling that can't be forwarded as a group).
 */
async function uploadWithCaption(
  client: any,
  sourceGroupId: string,
  targetGroupId: string,
  msgId: number,
  caption: string,
  filename: string,
): Promise<number> {
  const messages = await withTimeout<any>(
    client.getMessages(sourceGroupId, { ids: [msgId] }),
    META_CALL_TIMEOUT,
    `getMessages ${msgId}`,
  );
  const msg = messages[0];
  if (!msg || !msg.media) throw new Error(`Message ${msgId} not found or has no media`);

  const downloaded = await withTimeout(
    client.downloadMedia(msg, {}),
    TRANSFER_TIMEOUT,
    `downloadMedia ${msgId}`,
  ) as Buffer | null;
  if (!downloaded) throw new Error(`Download failed for message ${msgId}`);
  const buffer = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);

  const customFile = new CustomFile(filename, buffer.length, '', buffer);
  const fileHandle = await withTimeout(
    client.uploadFile({ file: customFile, workers: 4, maxBufferSize: buffer.length + 1 }),
    TRANSFER_TIMEOUT,
    `uploadFile ${filename}`,
  );
  const sent = await withTimeout(
    client.sendFile(targetGroupId, {
      file: fileHandle,
      caption,
      forceDocument: true,
      attributes: [new Api.DocumentAttributeFilename({ fileName: filename })],
    }),
    FORWARD_TIMEOUT,
    `sendFile ${filename}`,
  );
  return (sent as any).id as number;
}

/**
 * Bring a copy's metadata back in line with its source without touching the
 * file itself. Returns false if the copy turned out to be missing from
 * Telegram, in which case its index row has been dropped and the file belongs
 * back in the ordinary copy queue.
 */
export async function syncBackupMetadata(
  client: any,
  source: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  target: DiskIndexFileItem,
): Promise<boolean> {
  try {
    await syncMetadataToTarget(client, source, sourceGroupId, targetGroupId, target);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('MESSAGE_ID_INVALID')) return false;
    throw error;
  }
}

export async function uploadFileToTarget(
  client: any,
  file: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  targetKeys: Set<string>,
): Promise<'copied' | 'skipped' | 'metadataUpdated' | 'failed' | 'paused' | { error: string }> {
  const backupKeys = getBackupKeys(file);
  const existingTarget = backupKeys.some(key => targetKeys.has(key))
    ? await findBackupTargetItem(sourceGroupId, targetGroupId, file)
    : null;

  if (existingTarget) {
    if (hasSameBackupMetadata(file, existingTarget)) return 'skipped';
    try {
      await syncMetadataToTarget(client, file, sourceGroupId, targetGroupId, existingTarget);
      for (const key of getTargetBackupKeys({ ...file, sourceGroupId, sourceMessageId: file.id })) targetKeys.add(key);
      return 'metadataUpdated';
    } catch (syncErr) {
      const syncMsg = syncErr instanceof Error ? syncErr.message : String(syncErr);
      // Only a message that is genuinely gone justifies uploading the file
      // again; syncMetadataToTarget has already dropped the stale index row.
      // An un-editable caption no longer lands here — it is not a missing file.
      if (syncMsg.includes('MESSAGE_ID_INVALID')) {
        // stale index entry cleared, fall through to re-upload
      } else {
        throw syncErr;
      }
    }
  }

  try {
    await assertGroupCanAcceptUpload(targetGroupId, file.size || 0);
  } catch (error) {
    if (error instanceof Error && (error as Error & { code?: string }).code === 'GROUP_STORAGE_LIMIT') {
      return { error: 'Target group storage limit is reached. Select another backup group.' };
    }
    throw error;
  }

  const MAX_RETRIES = 3;
  const MAX_FLOOD_WAITS = 20;
  let floodWaitCount = 0;
  let lastErr: any;
  const rateLimiter = getRateLimiter();
  const fileSizeMB = (file.size || 0) / (1024 * 1024);
  const perSendSizeMB = file.isChunked && file.chunkIds?.length
    ? fileSizeMB / file.chunkIds.length
    : fileSizeMB;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (isPaused()) return 'paused';

    try {
      // ── CHUNKED FILE ────────────────────────────────────────────────────────
      if (file.isChunked && file.chunkIds?.length) {
        const newChunkIds: number[] = [];
        const uploadId = `backup-${file.id}-${Date.now()}`;

        for (let i = 0; i < file.chunkIds.length; i++) {
          if (isPaused()) return 'paused';

          const chunkMsgId = file.chunkIds[i];
          if (chunkMsgId === undefined) throw new Error(`Missing chunk id at index ${i}`);

          const chunkCaption = buildChunkMetadata(file, uploadId, i, file.chunkIds.length);

          let newMsgId: number;
          await rateLimiter.waitForToken(perSendSizeMB);
          if (isPaused()) return 'paused';

          try {
            newMsgId = await forwardWithCaption(client, sourceGroupId, targetGroupId, chunkMsgId, chunkCaption);
          } catch {
            // Forward not allowed → fall back to download/upload for this chunk
            newMsgId = await uploadWithCaption(
              client, sourceGroupId, targetGroupId,
              chunkMsgId, chunkCaption, `${file.filename}.part${i}`,
            );
          }

          newChunkIds.push(newMsgId);
          if (i < file.chunkIds.length - 1) {
            const sleepResult = await sleepUntilOrPaused(Date.now() + 300);
            if (sleepResult === 'paused') return 'paused';
          }
        }

        const firstChunkId = newChunkIds[0];
        if (firstChunkId === undefined) throw new Error('No chunk ids were copied');

        addItem(targetGroupId, {
          id: firstChunkId,
          type: 'file',
          filename: file.filename,
          path: file.path,
          size: file.size,
          mimeType: file.mimeType,
          date: Math.floor(Date.now() / 1000),
          ...(file.description !== undefined ? { description: file.description } : {}),
          ...(file.author !== undefined ? { author: file.author } : {}),
          ...(file.year !== undefined ? { year: file.year } : {}),
          ...(file.coverUrl !== undefined ? { coverUrl: file.coverUrl } : {}),
          ...(file.category !== undefined ? { category: file.category } : {}),
          ...(file.tags !== undefined ? { tags: file.tags } : {}),
          ...(file.isBroken !== undefined ? { isBroken: file.isBroken } : {}),
          ...(file.owner !== undefined ? { owner: file.owner } : {}),
          isChunked: true,
          chunkIds: newChunkIds,
          sourceGroupId,
          sourceMessageId: file.id,
        }, { skipBookSync: true });
        for (const key of getTargetBackupKeys(file)) targetKeys.add(key);
        return 'copied';
      }

      // ── SINGLE FILE ─────────────────────────────────────────────────────────
      const metadata = buildSingleFileMetadata(file);

      let newMsgId: number;
      await rateLimiter.waitForToken(perSendSizeMB);
      if (isPaused()) return 'paused';

      try {
        newMsgId = await forwardWithCaption(client, sourceGroupId, targetGroupId, file.id, metadata);
      } catch {
        // Forward not allowed → fall back to download/upload
        newMsgId = await uploadWithCaption(
          client, sourceGroupId, targetGroupId,
          file.id, metadata, file.filename,
        );
      }

      addItem(targetGroupId, {
        id: newMsgId,
        type: 'file',
        filename: file.filename,
        path: file.path,
        size: file.size ?? 0,
        mimeType: file.mimeType,
        date: Math.floor(Date.now() / 1000),
        ...(file.description !== undefined ? { description: file.description } : {}),
        ...(file.author !== undefined ? { author: file.author } : {}),
        ...(file.year !== undefined ? { year: file.year } : {}),
        ...(file.coverUrl !== undefined ? { coverUrl: file.coverUrl } : {}),
        ...(file.category !== undefined ? { category: file.category } : {}),
        ...(file.tags !== undefined ? { tags: file.tags } : {}),
        ...(file.isBroken !== undefined ? { isBroken: file.isBroken } : {}),
        ...(file.owner !== undefined ? { owner: file.owner } : {}),
        sourceGroupId,
        sourceMessageId: file.id,
      }, { skipBookSync: true });
      for (const key of getTargetBackupKeys(file)) targetKeys.add(key);
      return 'copied';

    } catch (err: any) {
      lastErr = err;

      const floodWaitSeconds = getFloodWaitSeconds(err);
      if (floodWaitSeconds !== null) {
        floodWaitCount++;
        if (floodWaitCount > MAX_FLOOD_WAITS) {
          return { error: `Aborted after ${MAX_FLOOD_WAITS} consecutive flood-wait retries: ${err.message}` };
        }
        const waitSec = floodWaitSeconds + 2;
        const state = readState();
        if (state) {
          state.nextAllowedAt = Date.now() + waitSec * 1000;
          writeState(state);
        }
        rateLimiter.applyBackoff(waitSec);
        const sleepResult = await sleepUntilOrPaused(Date.now() + waitSec * 1000);
        if (sleepResult === 'paused') return 'paused';
        // A flood-wait is not a "real" attempt: retry this iteration without
        // consuming the retry budget, but bounded by MAX_FLOOD_WAITS above so
        // it can never loop forever.
        attempt--;
        continue;
      }

      // Transient network error — exponential back-off
      const isNetwork =
        err.code === 'ECONNRESET' ||
        err.code === 'ETIMEDOUT' ||
        err.message?.includes('network') ||
        err.message?.includes('connect');
      if (isNetwork && attempt < MAX_RETRIES) {
        const sleepResult = await sleepUntilOrPaused(Date.now() + 1000 * Math.pow(3, attempt - 1));
        if (sleepResult === 'paused') return 'paused';
        continue;
      }

      if (attempt < MAX_RETRIES) {
        const sleepResult = await sleepUntilOrPaused(Date.now() + 1000 * attempt);
        if (sleepResult === 'paused') return 'paused';
      }
    }
  }

  return { error: lastErr?.message || 'Unknown error' };
}
