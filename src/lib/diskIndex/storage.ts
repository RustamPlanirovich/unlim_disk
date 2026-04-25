import fs from 'fs';
import path from 'path';
import { getTelegramClient } from '@/lib/telegram/client';
import { CustomFile } from 'telegram/client/uploads';
import { Api } from 'telegram';
import type { DiskIndex, DiskIndexMeta } from './types';

const DATA_DIR = path.join(process.cwd(), 'data');
const INDEX_CAPTION = JSON.stringify({ type: 'disk-index' });
const INDEX_FILENAME = 'disk-index.json';

// Per-group in-memory cache
const cache = new Map<string, { index: DiskIndex; timestamp: number }>();
const CACHE_TTL = 60_000;

function sanitizeGroupId(groupId: string): string {
  return groupId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function metaFile(groupId: string): string {
  return path.join(DATA_DIR, `disk-index-meta-${sanitizeGroupId(groupId)}.json`);
}

function readMeta(groupId: string): DiskIndexMeta | null {
  // Support legacy single-group meta file
  const legacyMeta = path.join(DATA_DIR, 'disk-index-meta.json');
  const file = metaFile(groupId);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8'));
    // Migrate legacy meta on first access
    if (fs.existsSync(legacyMeta)) {
      const meta = JSON.parse(fs.readFileSync(legacyMeta, 'utf-8'));
      writeMeta(groupId, meta);
      return meta;
    }
  } catch {}
  return null;
}

function writeMeta(groupId: string, meta: DiskIndexMeta): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = metaFile(groupId);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

function emptyIndex(indexMessageId: number): DiskIndex {
  return { version: 1, updatedAt: Date.now(), indexMessageId, items: { '/': [] } };
}

export function invalidateDiskIndexCache(groupId?: string): void {
  if (groupId) {
    cache.delete(groupId);
  } else {
    cache.clear();
  }
}

export function setCachedDiskIndex(groupId: string, index: DiskIndex): void {
  cache.set(groupId, { index, timestamp: Date.now() });
}

export function getCachedDiskIndex(groupId: string): DiskIndex | null {
  const entry = cache.get(groupId);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL) {
    cache.delete(groupId);
    return null;
  }
  return entry.index;
}

export async function loadDiskIndex(groupId: string): Promise<DiskIndex> {
  const cached = getCachedDiskIndex(groupId);
  if (cached) return cached;

  const meta = readMeta(groupId);
  if (!meta) return rebuildDiskIndex(groupId);

  const client = await getTelegramClient();
  const messages = await client.getMessages(groupId, { ids: [meta.indexMessageId] });
  const msg = messages[0];

  if (!msg || !msg.media) return rebuildDiskIndex(groupId);

  const downloaded = await client.downloadMedia(msg, {}) as Buffer | null;
  if (!downloaded) return rebuildDiskIndex(groupId);
  const buffer = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);
  const index: DiskIndex = JSON.parse(buffer.toString('utf-8'));

  const totalItems = Object.values(index.items).reduce((sum, arr) => sum + arr.length, 0);
  if (totalItems === 0) {
    console.log('[diskIndex] Index is empty, rebuilding from Telegram...');
    return rebuildDiskIndex(groupId);
  }

  setCachedDiskIndex(groupId, index);
  return index;
}

export async function saveDiskIndex(index: DiskIndex, groupId: string): Promise<void> {
  index.updatedAt = Date.now();

  const idsToDelete = [
    ...(index.indexMessageId ? [index.indexMessageId] : []),
    ...(index.staleIndexIds ?? []),
  ];
  delete index.staleIndexIds;

  const client = await getTelegramClient();
  const jsonBuffer = Buffer.from(JSON.stringify(index), 'utf-8');
  const customFile = new CustomFile(INDEX_FILENAME, jsonBuffer.length, '', jsonBuffer);

  const fileHandle = await client.uploadFile({
    file: customFile,
    workers: 1,
    maxBufferSize: jsonBuffer.length + 1,
  });

  if (idsToDelete.length > 0) {
    try {
      await client.invoke(
        new Api.channels.DeleteMessages({
          channel: groupId,
          id: idsToDelete,
        })
      );
    } catch {}
  }

  const sent = await client.sendFile(groupId, {
    file: fileHandle,
    caption: INDEX_CAPTION,
    forceDocument: true,
    attributes: [new Api.DocumentAttributeFilename({ fileName: INDEX_FILENAME })],
  });
  index.indexMessageId = (sent as any).id;
  writeMeta(groupId, { indexMessageId: index.indexMessageId });

  setCachedDiskIndex(groupId, index);
}

export async function getOrCreateDiskIndex(groupId: string): Promise<DiskIndex> {
  const client = await getTelegramClient();
  const jsonBuffer = Buffer.from(JSON.stringify({ version: 1, updatedAt: Date.now(), indexMessageId: 0, items: { '/': [] } }), 'utf-8');
  const customFile = new CustomFile(INDEX_FILENAME, jsonBuffer.length, '', jsonBuffer);

  const fileHandle = await client.uploadFile({
    file: customFile,
    workers: 1,
    maxBufferSize: jsonBuffer.length + 1,
  });

  const sent = await client.sendFile(groupId, {
    file: fileHandle,
    caption: INDEX_CAPTION,
    forceDocument: true,
    attributes: [new Api.DocumentAttributeFilename({ fileName: INDEX_FILENAME })],
  });

  const indexMessageId = (sent as any).id;
  writeMeta(groupId, { indexMessageId });

  const index = emptyIndex(indexMessageId);
  setCachedDiskIndex(groupId, index);
  return index;
}

export async function rebuildDiskIndex(groupId: string): Promise<DiskIndex> {
  const client = await getTelegramClient();
  const fetched = await client.getMessages(groupId, { limit: 1000 });

  console.log(`[rebuildDiskIndex] groupId=${groupId} fetched=${fetched.length} messages`);

  const meta = readMeta(groupId);

  // Collect all disk-index message ids so saveDiskIndex can delete them all
  const existingIndexIds: number[] = [];
  for (const msg of fetched as any[]) {
    try {
      if (msg.message) {
        const parsed = JSON.parse(msg.message);
        if (parsed?.type === 'disk-index') existingIndexIds.push(msg.id);
      }
    } catch {}
  }

  console.log(`[rebuildDiskIndex] existingIndexIds=${JSON.stringify(existingIndexIds)}`);

  // Use the most recent known index id, or the last found one
  const knownIndexId = meta?.indexMessageId ?? (existingIndexIds[0] ?? 0);
  const staleIds = existingIndexIds.filter(id => id !== knownIndexId);

  const index: DiskIndex = {
    version: 1,
    updatedAt: Date.now(),
    indexMessageId: knownIndexId,
    staleIndexIds: staleIds.length > 0 ? staleIds : undefined,
    items: { '/': [] },
  };

  const groupedFiles: Record<string, any> = {};

  for (const msg of fetched as any[]) {
    if (existingIndexIds.includes(msg.id)) continue;

    let metadata: any = { type: 'file', filename: 'Unknown', path: '/' };
    try {
      if (msg.message) {
        const parsed = JSON.parse(msg.message);
        if (parsed && typeof parsed === 'object') metadata = { ...metadata, ...parsed };
      }
    } catch {
      metadata.filename = msg.message || 'Unknown';
    }

    if (metadata.type === 'disk-index') continue;

    if (!msg.media && metadata.type === 'folder') {
      const bucket = metadata.path || '/';
      if (!index.items[bucket]) index.items[bucket] = [];
      index.items[bucket].push({ id: msg.id, type: 'folder', name: metadata.name, path: bucket, date: msg.date });
      continue;
    }

    if (msg.media && (msg.media.document || msg.media.photo)) {
      const doc = msg.media.document;
      const photo = msg.media.photo;
      if (!metadata.path) metadata.path = '/';

      if (metadata.filename === 'Unknown') {
        if (doc) {
          const attr = doc.attributes?.find((a: any) => a.className === 'DocumentAttributeFilename');
          if (attr) metadata.filename = attr.fileName;
        } else if (photo) {
          metadata.filename = `Photo_${msg.id}.jpg`;
        }
      }

      const size = parseInt(doc?.size || '0');
      const mimeType = doc?.mimeType || (photo ? 'image/jpeg' : 'application/octet-stream');

      if (metadata.uploadId) {
        if (!groupedFiles[metadata.uploadId]) {
          groupedFiles[metadata.uploadId] = {
            id: msg.id,
            type: 'file',
            filename: metadata.originalFilename || metadata.filename,
            path: metadata.path,
            description: metadata.description,
            author: metadata.author,
            year: metadata.year,
            coverUrl: metadata.coverUrl,
            category: metadata.category,
            size: metadata.originalSize || size,
            date: msg.date,
            mimeType: metadata.mimeType || mimeType,
            isChunked: true,
            chunks: [],
          };
        }
        groupedFiles[metadata.uploadId].chunks.push({ index: metadata.chunkIndex ?? 0, id: msg.id });
      } else {
        const bucket = metadata.path;
        if (!index.items[bucket]) index.items[bucket] = [];
        index.items[bucket].push({
          id: msg.id,
          type: 'file',
          filename: metadata.filename,
          path: bucket,
          description: metadata.description,
          author: metadata.author,
          year: metadata.year,
          coverUrl: metadata.coverUrl,
          category: metadata.category,
          size,
          date: msg.date,
          mimeType,
        });
      }
    }
  }

  for (const group of Object.values(groupedFiles) as any[]) {
    group.chunks.sort((a: any, b: any) => a.index - b.index);
    group.chunkIds = group.chunks.map((c: any) => c.id);
    delete group.chunks;
    const bucket = group.path;
    if (!index.items[bucket]) index.items[bucket] = [];
    index.items[bucket].push(group);
  }

  const totalFound = Object.values(index.items).reduce((sum, arr) => sum + arr.length, 0);
  console.log(`[rebuildDiskIndex] totalFound=${totalFound} items across paths: ${JSON.stringify(Object.keys(index.items))}`);

  // Reconstruct virtual folder entries from file paths (backup doesn't copy folder messages)
  const allPaths = Object.keys(index.items).filter(p => p !== '/');
  for (const filePath of allPaths) {
    const parts = filePath.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const parentPath = i === 0 ? '/' : '/' + parts.slice(0, i).join('/');
      const folderName = parts[i];
      if (!index.items[parentPath]) index.items[parentPath] = [];
      const alreadyExists = index.items[parentPath].some(
        item => item.type === 'folder' && item.name === folderName
      );
      if (!alreadyExists) {
        const virtualId = -Math.abs((parentPath + '/' + folderName).split('').reduce((h, c) => (Math.imul(31, h) + c.charCodeAt(0)) | 0, 0)) - 1;
        index.items[parentPath].push({ id: virtualId, type: 'folder', name: folderName, path: parentPath, date: 0 });
      }
    }
  }

  await saveDiskIndex(index, groupId);
  return index;
}
