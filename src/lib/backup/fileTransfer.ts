import fs from 'fs';
import path from 'path';
import { dataPath } from '@/lib/paths';
import { Api } from 'telegram';
import { CustomFile } from '@/lib/telegram/gramjs';
import { withTelegramSession } from '@/lib/telegram/client';
import { editCaptionWithAnyAccount, stringifyMetadataCaption } from '@/lib/drive/messageMetadata';
import { addItem, removeItems } from '@/lib/diskIndex/operations';
import { findBackupTargetItem } from '@/lib/diskIndex/db';
import { assertGroupCanAcceptUpload } from '@/lib/groups/limits';
import { getFloodWaitSeconds } from '@/lib/telegram/floodWait';
import { getRateLimiter } from '@/lib/upload/rateLimiter';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';
import { createLogger } from '@/lib/logger';
import { setNextAllowedAt, type BackupRunControl } from './state';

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

// 'paused' stands for any reason to stop — a pause, or the run having been
// superseded; the runner tells the two apart (see getRunStopReason).
async function sleepUntilOrPaused(deadline: number, run: BackupRunControl): Promise<'paused' | 'elapsed'> {
  while (Date.now() < deadline) {
    if (run.shouldStop()) return 'paused';
    await sleep(Math.min(1000, deadline - Date.now()));
  }
  return run.shouldStop() ? 'paused' : 'elapsed';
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

function buildSingleFileMetadata(file: DiskIndexFileItem): string {
  return stringifyMetadataCaption(cleanMetadataObject({
    filename: file.filename,
    path: file.path,
    // Which source file this is a copy of. It used to live only in the target's
    // index row, so a rebuild of the target — which reads these captions and
    // nothing else — erased it. Without the link a renamed source file matches
    // no copy by path and name, the run calls it missing and copies it again,
    // and the old-named copy stays in the group forever. That is where 2093 of
    // the 2752 stale rows in one backup group came from.
    sourceGroupId: file.sourceGroupId,
    sourceMessageId: file.sourceMessageId,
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
    // Same link as a single file's caption carries, for the same reason.
    sourceGroupId: file.sourceGroupId,
    sourceMessageId: file.sourceMessageId,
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

/**
 * The copy this index row points at is not in the target group.
 *
 * Its own class rather than a string in an error message: the previous version
 * of this decision was `message.includes('MESSAGE_ID_INVALID')` on a failed
 * caption edit, which is also what Telegram says when the account attempting
 * the edit simply cannot address someone else's message — and acting on it
 * deleted 37157 rows whose files were sitting in the group all along.
 */
class MissingCopyError extends Error {}

/**
 * How many caption edits in a row must come back MESSAGE_ID_INVALID before a
 * group is written off as un-editable for the rest of the run.
 *
 * That error means "this account cannot address that message", and every
 * account in the pool answering it means none of them posted the copy. Whoever
 * did is not signed in any more, and nothing about that changes between one
 * message and the next — so the remaining tens of thousands of attempts are
 * known-doomed round trips. One run spent 17269 of them, two per file, to learn
 * the same thing 17269 times.
 *
 * A count rather than a single failure, because the pool may hold the author of
 * *some* of the copies: a group where edits do work says so within the first few
 * files, and any success clears the tally. Fifty is far more than that costs and
 * far less than the pointless hour.
 */
const CAPTION_EDIT_FAILURE_LIMIT = 50;

const captionEditFailures = new Map<string, number>();
const captionEditBlocked = new Set<string>();

/**
 * Forgets what the previous run learned. The pool's accounts can change between
 * runs, so the verdict must not outlive the run that reached it.
 */
export function resetCaptionEditBreaker(): void {
  captionEditFailures.clear();
  captionEditBlocked.clear();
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

  // The one honest proof that a copy is gone: asked for its messages, got
  // nothing back. This is the check that used to be a silent `continue`, while
  // the deletion hung off a failed edit instead. For a chunked file any missing
  // chunk makes the copy unusable, so the whole row goes.
  if (ids.some((_, index) => !messages[index]?.id)) {
    logger.warn('Copy is missing from the target group, dropping its index row', {
      targetGroupId,
      filename: source.filename,
      path: source.path,
    });
    await removeItems(targetGroupId, [target.id]);
    throw new MissingCopyError(`Copy of ${source.filename} is not in ${targetGroupId}`);
  }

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

    // Already established this run that no signed-in account can edit anything
    // here. The caption stays as it is either way; skipping straight to the
    // local sync just stops paying Telegram to say so again.
    if (captionEditBlocked.has(targetGroupId)) {
      captionLocked = true;
      break;
    }

    try {
      // Whichever account authored the copy has to be the one editing it, and
      // the peer needs that account's own access hash.
      await editCaptionWithAnyAccount(targetGroupId, msg.id, nextCaption);
      // An edit that lands proves the pool can edit here, so the tally starts
      // over: a later failure is about that message, not about the group.
      captionEditFailures.delete(targetGroupId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Nothing here means the file is gone — getMessages just handed it over.
      // MESSAGE_ID_INVALID survived the whole pool, so no account can edit this
      // one; MESSAGE_EDIT_TIME_EXPIRED is Telegram's 48-hour window. Either way
      // the bytes in the target are the right bytes and the caption is simply
      // frozen: sync the index and leave the message alone.
      if (message.includes('MESSAGE_ID_INVALID') || message.includes('MESSAGE_EDIT_TIME_EXPIRED')) {
        // Only MESSAGE_ID_INVALID counts towards writing the group off: it is
        // about which accounts are signed in, which is the same for every
        // message. MESSAGE_EDIT_TIME_EXPIRED is about this message's age, and a
        // younger one next to it may still be editable.
        if (message.includes('MESSAGE_ID_INVALID')) {
          const failures = (captionEditFailures.get(targetGroupId) ?? 0) + 1;
          captionEditFailures.set(targetGroupId, failures);
          if (failures >= CAPTION_EDIT_FAILURE_LIMIT) {
            captionEditBlocked.add(targetGroupId);
            logger.warn('No signed-in account can edit captions in this group; syncing metadata in the index only for the rest of the run', {
              targetGroupId,
              consecutiveFailures: failures,
            });
          }
        }
        captionLocked = true;
        break;
      }
      if (!message.includes('MESSAGE_NOT_MODIFIED')) throw error;
    }
  }

  await addItem(targetGroupId, withSyncedMetadata(target, source, sourceGroupId), { skipBookSync: true });

  if (captionLocked) {
    logger.info('Caption not editable, metadata synced in the index only', {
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
  _client: unknown,
  sourceGroupId: string,
  targetGroupId: string,
  msgId: number,
  caption: string,
): Promise<number> {
  // Fetched and re-sent by the same account: the media in a fetched message
  // carries that account's access hash and file reference, which another
  // account in the pool cannot use.
  return withTelegramSession(async telegram => {
    const messages = await withTimeout<any>(
      telegram.getMessages(sourceGroupId, { ids: [msgId] }),
      META_CALL_TIMEOUT,
      `getMessages ${msgId}`,
    );
    const msg = messages[0];
    if (!msg || !msg.media) throw new Error(`Message ${msgId} not found or has no media`);

    const sent = await withTimeout(
      telegram.sendFile(targetGroupId, {
        file: msg,
        caption: caption,
      }),
      FORWARD_TIMEOUT,
      `forward sendFile ${msgId}`,
    );

    return (sent as any).id as number;
  }, 'backup forward', [sourceGroupId, targetGroupId]);
}

/**
 * Full download → re-upload fallback for cases where forwarding is not
 * possible (e.g. the source group has restricted forwarding, or the file
 * requires chunked handling that can't be forwarded as a group).
 */
async function uploadWithCaption(
  _client: unknown,
  sourceGroupId: string,
  targetGroupId: string,
  msgId: number,
  caption: string,
  filename: string,
): Promise<number> {
  // Through a temporary file, not memory. This path runs on any forward error,
  // timeouts included, and a single-message file can be 2–4 GB: held as a
  // Buffer, plus the copy uploadFile was handed, it could take the server down
  // in the middle of a backup. Under data/, not the system temp dir, which on
  // this host is a tmpfs — memory again.
  const tmpRoot = dataPath('tmp');
  await fs.promises.mkdir(tmpRoot, { recursive: true });
  const tmpDir = await fs.promises.mkdtemp(path.join(tmpRoot, 'backup-'));
  const tmpFile = path.join(tmpDir, 'payload');
  try {
    // One account throughout: the fetched message's media is only valid for the
    // account that fetched it, and uploaded parts only for the one that sent them.
    return await withTelegramSession(async telegram => {
      const messages = await withTimeout<any>(
        telegram.getMessages(sourceGroupId, { ids: [msgId] }),
        META_CALL_TIMEOUT,
        `getMessages ${msgId}`,
      );
      const msg = messages[0];
      if (!msg || !msg.media) throw new Error(`Message ${msgId} not found or has no media`);

      const downloaded = await withTimeout(
        telegram.downloadMedia(msg, { outputFile: tmpFile }),
        TRANSFER_TIMEOUT,
        `downloadMedia ${msgId}`,
      );
      if (downloaded === undefined) throw new Error(`Download failed for message ${msgId}`);
      const { size } = await fs.promises.stat(tmpFile);

      const customFile = new CustomFile(filename, size, tmpFile);
      const fileHandle = await withTimeout(
        telegram.uploadFile({ file: customFile, workers: 4 }),
        TRANSFER_TIMEOUT,
        `uploadFile ${filename}`,
      );
      const sent = await withTimeout(
        telegram.sendFile(targetGroupId, {
          file: fileHandle,
          caption,
          forceDocument: true,
          attributes: [new Api.DocumentAttributeFilename({ fileName: filename })],
        }),
        FORWARD_TIMEOUT,
        `sendFile ${filename}`,
      );
      return (sent as any).id as number;
    }, 'backup re-upload', [sourceGroupId, targetGroupId]);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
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
    if (error instanceof MissingCopyError) return false;
    throw error;
  }
}

export async function uploadFileToTarget(
  client: any,
  file: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  targetKeys: Set<string>,
  run: BackupRunControl,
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
      // Only a message that is genuinely gone justifies uploading the file
      // again; syncMetadataToTarget has already dropped the stale index row.
      // An un-editable caption no longer lands here — it is not a missing file.
      if (!(syncErr instanceof MissingCopyError)) throw syncErr;
      // stale index entry cleared, fall through to re-upload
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
    if (run.shouldStop()) return 'paused';

    try {
      // ── CHUNKED FILE ────────────────────────────────────────────────────────
      if (file.isChunked && file.chunkIds?.length) {
        const newChunkIds: number[] = [];
        const uploadId = `backup-${file.id}-${Date.now()}`;

        for (let i = 0; i < file.chunkIds.length; i++) {
          if (run.shouldStop()) return 'paused';

          const chunkMsgId = file.chunkIds[i];
          if (chunkMsgId === undefined) throw new Error(`Missing chunk id at index ${i}`);

          const chunkCaption = buildChunkMetadata(file, uploadId, i, file.chunkIds.length);

          let newMsgId: number;
          await rateLimiter.waitForToken(perSendSizeMB);
          if (run.shouldStop()) return 'paused';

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
            const sleepResult = await sleepUntilOrPaused(Date.now() + 300, run);
            if (sleepResult === 'paused') return 'paused';
          }
        }

        const firstChunkId = newChunkIds[0];
        if (firstChunkId === undefined) throw new Error('No chunk ids were copied');

        await addItem(targetGroupId, {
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
      if (run.shouldStop()) return 'paused';

      try {
        newMsgId = await forwardWithCaption(client, sourceGroupId, targetGroupId, file.id, metadata);
      } catch {
        // Forward not allowed → fall back to download/upload
        newMsgId = await uploadWithCaption(
          client, sourceGroupId, targetGroupId,
          file.id, metadata, file.filename,
        );
      }

      await addItem(targetGroupId, {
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
        // Just the countdown, and only on this run's row. Reading the whole
        // state and writing it back raced the runner's own writes, and could
        // land on a row another run had taken over in the meantime.
        setNextAllowedAt(run.runId, Date.now() + waitSec * 1000);
        rateLimiter.applyBackoff(waitSec);
        const sleepResult = await sleepUntilOrPaused(Date.now() + waitSec * 1000, run);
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
        const sleepResult = await sleepUntilOrPaused(Date.now() + 1000 * Math.pow(3, attempt - 1), run);
        if (sleepResult === 'paused') return 'paused';
        continue;
      }

      if (attempt < MAX_RETRIES) {
        const sleepResult = await sleepUntilOrPaused(Date.now() + 1000 * attempt, run);
        if (sleepResult === 'paused') return 'paused';
      }
    }
  }

  return { error: lastErr?.message || 'Unknown error' };
}
