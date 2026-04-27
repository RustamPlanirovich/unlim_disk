import { Api } from 'telegram';
import { CustomFile } from 'telegram/client/uploads';
import { addItem } from '@/lib/diskIndex/operations';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';
import { readState, writeState, isPaused } from './state';

export async function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

export async function copyMessageToTarget(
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

function getBackupKey(file: Pick<DiskIndexFileItem, 'sourceGroupId' | 'sourceMessageId' | 'size' | 'mimeType' | 'filename' | 'isChunked' | 'chunkIds'>): string {
  if (file.sourceGroupId && file.sourceMessageId !== undefined) return `${file.sourceGroupId}::${file.sourceMessageId}`;
  if (file.isChunked && file.chunkIds?.length) return `chunked::${file.size}::${file.mimeType}::${file.filename}::${file.chunkIds.length}`;
  return `fallback::${file.size}::${file.mimeType}::${file.filename}`;
}

export async function uploadFileToTarget(
  client: any,
  file: DiskIndexFileItem,
  sourceGroupId: string,
  targetGroupId: string,
  targetKeys: Set<string>,
): Promise<'copied' | 'skipped' | 'failed' | 'paused' | { error: string }> {
  const key = getBackupKey(file);
  if (targetKeys.has(key)) return 'skipped';

  const MAX_RETRIES = 3;
  let lastErr: any;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (isPaused()) return 'paused';
    try {
      if (file.isChunked && file.chunkIds?.length) {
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
          sourceGroupId,
          sourceMessageId: file.id,
        });
        targetKeys.add(key);
        return 'copied';
      }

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
        sourceGroupId,
        sourceMessageId: file.id,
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
