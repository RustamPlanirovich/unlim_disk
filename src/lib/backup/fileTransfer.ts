import { Api } from 'telegram';
import { CustomFile } from 'telegram/client/uploads';
import { addItem } from '@/lib/diskIndex/operations';
import { assertGroupCanAcceptUpload } from '@/lib/groups/limits';
import { getFloodWaitSeconds } from '@/lib/telegram/floodWait';
import { getRateLimiter } from '@/lib/upload/rateLimiter';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';
import { readState, writeState, isPaused } from './state';

export async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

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
  const messages = await client.getMessages(sourceGroupId, { ids: [msgId] });
  const msg = messages[0];
  if (!msg || !msg.media) throw new Error(`Message ${msgId} not found or has no media`);

  const sent = await client.sendFile(targetGroupId, {
    file: msg,
    caption: caption,
  });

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
  const messages = await client.getMessages(sourceGroupId, { ids: [msgId] });
  const msg = messages[0];
  if (!msg || !msg.media) throw new Error(`Message ${msgId} not found or has no media`);

  const downloaded = await client.downloadMedia(msg, {}) as Buffer | null;
  if (!downloaded) throw new Error(`Download failed for message ${msgId}`);
  const buffer = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);

  const customFile = new CustomFile(filename, buffer.length, '', buffer);
  const fileHandle = await client.uploadFile({ file: customFile, workers: 4, maxBufferSize: buffer.length + 1 });
  const sent = await client.sendFile(targetGroupId, {
    file: fileHandle,
    caption,
    forceDocument: true,
    attributes: [new Api.DocumentAttributeFilename({ fileName: filename })],
  });
  return (sent as any).id as number;
}

export async function uploadFileToTarget(
  client: any,
  file: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  targetKeys: Set<string>,
): Promise<'copied' | 'skipped' | 'failed' | 'paused' | { error: string }> {
  const backupKeys = getBackupKeys(file);
  if (backupKeys.some(key => targetKeys.has(key))) return 'skipped';

  try {
    assertGroupCanAcceptUpload(targetGroupId, file.size || 0);
  } catch (error) {
    if (error instanceof Error && (error as Error & { code?: string }).code === 'GROUP_STORAGE_LIMIT') {
      return { error: 'Target group storage limit is reached. Select another backup group.' };
    }
    throw error;
  }

  const MAX_RETRIES = 3;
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

          const chunkCaption = JSON.stringify({
            filename: file.filename,
            path: file.path,
            uploadId,
            chunkIndex: i,
            totalChunks: file.chunkIds.length,
            originalSize: file.size,
            mimeType: file.mimeType,
          });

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
          isChunked: true,
          chunkIds: newChunkIds,
          sourceGroupId,
          sourceMessageId: file.id,
        });
        for (const key of getTargetBackupKeys(file)) targetKeys.add(key);
        return 'copied';
      }

      // ── SINGLE FILE ─────────────────────────────────────────────────────────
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

      // Fetch the forwarded / uploaded message to read server-side metadata
      const [sent] = await client.getMessages(targetGroupId, { ids: [newMsgId] });
      const doc = (sent as any)?.media?.document;

      addItem(targetGroupId, {
        id: newMsgId,
        type: 'file',
        filename: file.filename,
        path: file.path,
        size: parseInt(doc?.size || String(file.size)),
        mimeType: file.mimeType,
        date: (sent as any)?.date ?? Math.floor(Date.now() / 1000),
        ...(file.description !== undefined ? { description: file.description } : {}),
        ...(file.author !== undefined ? { author: file.author } : {}),
        ...(file.year !== undefined ? { year: file.year } : {}),
        ...(file.coverUrl !== undefined ? { coverUrl: file.coverUrl } : {}),
        ...(file.category !== undefined ? { category: file.category } : {}),
        sourceGroupId,
        sourceMessageId: file.id,
      });
      for (const key of getTargetBackupKeys(file)) targetKeys.add(key);
      return 'copied';

    } catch (err: any) {
      lastErr = err;

      const floodWaitSeconds = getFloodWaitSeconds(err);
      if (floodWaitSeconds !== null) {
        const waitSec = floodWaitSeconds + 2;
        const state = readState();
        if (state) {
          state.nextAllowedAt = Date.now() + waitSec * 1000;
          writeState(state);
        }
        rateLimiter.applyBackoff(waitSec);
        const sleepResult = await sleepUntilOrPaused(Date.now() + waitSec * 1000);
        if (sleepResult === 'paused') return 'paused';
        attempt = Math.max(0, attempt - 1);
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
