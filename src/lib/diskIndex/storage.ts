import fs from 'fs';
import path from 'path';
import { getTelegramClient } from '@/lib/telegram/client';
import { CustomFile } from 'telegram/client/uploads';
import { Api } from 'telegram';
import type { DiskIndex, DiskIndexMeta } from './types';

const DATA_DIR = path.join(process.cwd(), 'data');
const META_FILE = path.join(DATA_DIR, 'disk-index-meta.json');
const INDEX_CAPTION = JSON.stringify({ type: 'disk-index' });
const INDEX_FILENAME = 'disk-index.json';

// In-memory cache
let cachedIndex: DiskIndex | null = null;
let cacheTimestamp = 0;
const CACHE_TTL = 60_000;

function readMeta(): DiskIndexMeta | null {
  try {
    if (fs.existsSync(META_FILE)) {
      return JSON.parse(fs.readFileSync(META_FILE, 'utf-8'));
    }
  } catch {}
  return null;
}

function writeMeta(meta: DiskIndexMeta): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = META_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf-8');
  fs.renameSync(tmp, META_FILE);
}

function emptyIndex(indexMessageId: number): DiskIndex {
  return { version: 1, updatedAt: Date.now(), indexMessageId, items: { '/': [] } };
}

export function invalidateDiskIndexCache(): void {
  cachedIndex = null;
  cacheTimestamp = 0;
}

export function setCachedDiskIndex(index: DiskIndex): void {
  cachedIndex = index;
  cacheTimestamp = Date.now();
}

export function getCachedDiskIndex(): DiskIndex | null {
  if (!cachedIndex) return null;
  if (Date.now() - cacheTimestamp > CACHE_TTL) {
    invalidateDiskIndexCache();
    return null;
  }
  return cachedIndex;
}

export async function loadDiskIndex(): Promise<DiskIndex> {
  const cached = getCachedDiskIndex();
  if (cached) return cached;

  const meta = readMeta();
  if (!meta) {
    return getOrCreateDiskIndex();
  }

  const groupId = process.env.TELEGRAM_GROUP_ID!;
  const client = await getTelegramClient();

  const messages = await client.getMessages(groupId, { ids: [meta.indexMessageId] });
  const msg = messages[0];

  if (!msg || !msg.media) {
    // Message gone — rebuild
    return rebuildDiskIndex();
  }

  // Download the document
  const downloaded = await client.downloadMedia(msg, {}) as Buffer | null;
  if (!downloaded) return rebuildDiskIndex();
  const buffer = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);
  const index: DiskIndex = JSON.parse(buffer.toString('utf-8'));

  // If index is empty (first run), rebuild from Telegram messages
  const totalItems = Object.values(index.items).reduce((sum, arr) => sum + arr.length, 0);
  if (totalItems === 0) {
    console.log('[diskIndex] Index is empty, rebuilding from Telegram...');
    return rebuildDiskIndex();
  }

  setCachedDiskIndex(index);
  return index;
}

export async function saveDiskIndex(index: DiskIndex): Promise<void> {
  index.updatedAt = Date.now();

  const groupId = process.env.TELEGRAM_GROUP_ID!;
  const client = await getTelegramClient();
  const jsonBuffer = Buffer.from(JSON.stringify(index), 'utf-8');
  const customFile = new CustomFile(INDEX_FILENAME, jsonBuffer.length, '', jsonBuffer);

  const fileHandle = await client.uploadFile({
    file: customFile,
    workers: 1,
    maxBufferSize: jsonBuffer.length + 1,
  });

  // Delete old index message if it exists, then send a new one
  if (index.indexMessageId) {
    try {
      await client.invoke(
        new Api.channels.DeleteMessages({
          channel: groupId,
          id: [index.indexMessageId],
        })
      );
    } catch {
      // Ignore if already deleted
    }
  }

  const sent = await client.sendFile(groupId, {
    file: fileHandle,
    caption: INDEX_CAPTION,
    forceDocument: true,
    attributes: [new Api.DocumentAttributeFilename({ fileName: INDEX_FILENAME })],
  });
  index.indexMessageId = (sent as any).id;
  writeMeta({ indexMessageId: index.indexMessageId });

  setCachedDiskIndex(index);
}

export async function getOrCreateDiskIndex(): Promise<DiskIndex> {
  const groupId = process.env.TELEGRAM_GROUP_ID!;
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
  writeMeta({ indexMessageId });

  const index = emptyIndex(indexMessageId);
  setCachedDiskIndex(index);
  return index;
}

export async function rebuildDiskIndex(): Promise<DiskIndex> {
  const groupId = process.env.TELEGRAM_GROUP_ID!;
  const client = await getTelegramClient();
  const fetched = await client.getMessages(groupId, { limit: 1000 });

  const meta = readMeta();
  const index: DiskIndex = {
    version: 1,
    updatedAt: Date.now(),
    indexMessageId: meta?.indexMessageId ?? 0,
    items: { '/': [] },
  };

  const groupedFiles: Record<string, any> = {};

  for (const msg of fetched as any[]) {
    // Skip the index message itself
    if (meta && msg.id === meta.indexMessageId) continue;

    let metadata: any = { type: 'file', filename: 'Unknown', path: '/' };
    try {
      if (msg.message) {
        const parsed = JSON.parse(msg.message);
        if (parsed && typeof parsed === 'object') metadata = { ...metadata, ...parsed };
      }
    } catch {
      metadata.filename = msg.message || 'Unknown';
    }

    // Skip the disk-index marker message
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

  // Collapse chunked files
  for (const group of Object.values(groupedFiles) as any[]) {
    group.chunks.sort((a: any, b: any) => a.index - b.index);
    group.chunkIds = group.chunks.map((c: any) => c.id);
    delete group.chunks;
    const bucket = group.path;
    if (!index.items[bucket]) index.items[bucket] = [];
    index.items[bucket].push(group);
  }

  await saveDiskIndex(index);
  return index;
}
