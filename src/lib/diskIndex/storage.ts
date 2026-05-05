import fs from 'fs';
import path from 'path';
import { getTelegramClient } from '@/lib/telegram/client';
import { CustomFile } from 'telegram/client/uploads';
import { Api } from 'telegram';
import type { DiskIndex, DiskIndexItem, DiskIndexMeta } from './types';
import {
  closeDb,
  diskIndexToRows,
  getDb,
  getDiskDbPath,
  getDiskMeta,
  isDiskDbEmpty,
  replaceGroupItems,
  rowsToDiskIndex,
  setDiskMeta,
} from './db';
import { purgeExpired } from './operations';
import { syncBookSearchIndex } from '@/lib/books/indexer';
import { createLogger } from '@/lib/logger';

const DATA_DIR = path.join(process.cwd(), 'data');
const INDEX_CAPTION = JSON.stringify({ type: 'disk-index-db' });
const INDEX_FILENAME = 'disk.db';
const logger = createLogger('disk-index-storage');

function sanitizeGroupId(groupId: string): string {
  return groupId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function metaFile(groupId: string): string {
  return path.join(DATA_DIR, `disk-index-meta-${sanitizeGroupId(groupId)}.json`);
}

function readMeta(groupId: string): DiskIndexMeta | null {
  const legacyMeta = path.join(DATA_DIR, 'disk-index-meta.json');
  const file = metaFile(groupId);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (fs.existsSync(legacyMeta)) {
      const meta = JSON.parse(fs.readFileSync(legacyMeta, 'utf-8'));
      writeMeta(groupId, meta);
      return meta;
    }
  } catch {}
  return getDiskMeta(groupId);
}

function writeMeta(groupId: string, meta: DiskIndexMeta): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = metaFile(groupId);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
  setDiskMeta(groupId, meta.indexMessageId);
}

function emptyIndex(indexMessageId: number): DiskIndex {
  return { version: 1, updatedAt: Date.now(), indexMessageId, items: { '/': [] } };
}

const diskIndexCache = new Map<string, { index: DiskIndex; updatedAt: number }>();
const DISK_INDEX_CACHE_TTL_MS = 30_000;

export function invalidateDiskIndexCache(groupId?: string): void {
  if (groupId) {
    diskIndexCache.delete(groupId);
    return;
  }
  diskIndexCache.clear();
}

export function setCachedDiskIndex(groupId: string, index: DiskIndex): void {
  diskIndexCache.set(groupId, { index, updatedAt: Date.now() });
}

export function getCachedDiskIndex(groupId: string): DiskIndex | null {
  const cached = diskIndexCache.get(groupId);
  if (!cached) return null;
  if (Date.now() - cached.updatedAt > DISK_INDEX_CACHE_TTL_MS) {
    diskIndexCache.delete(groupId);
    return null;
  }
  return cached.index;
}

function rowsToIndex(groupId: string): DiskIndex {
  getDb();
  const rows = getDb()
    .prepare('SELECT * FROM items WHERE group_id = ? ORDER BY path, date, id')
    .all(groupId);
  const meta = readMeta(groupId);
  return rowsToDiskIndex(groupId, rows, meta?.indexMessageId ?? 0);
}

async function restoreDbFromTelegram(groupId: string): Promise<boolean> {
  const client = await getTelegramClient();
  const messages = await client.getMessages(groupId, { limit: 1000 });
  const dbMessage = (messages as any[]).find(msg => {
    try {
      return msg.message && JSON.parse(msg.message)?.type === 'disk-index-db';
    } catch {
      return false;
    }
  });

  if (!dbMessage?.media) return false;

  const downloaded = await client.downloadMedia(dbMessage, {}) as Buffer | null;
  if (!downloaded) return false;

  const dbPath = getDiskDbPath();
  const tmpPath = dbPath + '.restore-tmp';

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  // 1. Write the downloaded buffer to a temp file – the live db is untouched
  //    if the download turns out to be corrupt or incomplete.
  const buf = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);
  fs.writeFileSync(tmpPath, buf);

  // 2. Close the live connection so better-sqlite3 flushes WAL and releases
  //    its lock on the file before we swap it.
  closeDb();

  // 3. Atomic rename: on POSIX this is a single syscall – there is no moment
  //    where neither the old nor the new file exists on the same filesystem.
  fs.renameSync(tmpPath, dbPath);

  // Remove stale WAL/SHM that belonged to the previous DB file — if left in
  // place SQLite will try to apply them to the restored DB and fail with
  // "file is not a database".
  for (const suffix of ['-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch {}
  }

  // 4. Re-open: runs initDb (CREATE TABLE IF NOT EXISTS) and runMigrations so
  //    any schema gaps between the restored file and the current codebase are
  //    filled automatically.
  getDb();

  return true;
}

async function ensureDb(groupId: string): Promise<void> {
  getDb();
  if (!isDiskDbEmpty()) {
    autoPurgeExpired(groupId);
    return;
  }

  if (await restoreDbFromTelegram(groupId)) {
    autoPurgeExpired(groupId);
    return;
  }

  const legacy = readMeta(groupId);
  if (legacy) return;

  await rebuildDiskIndex(groupId);
}

function autoPurgeExpired(groupId: string): void {
  try {
    const ids = purgeExpired(groupId);
    if (ids.length === 0) return;
    getTelegramClient().then(client =>
      client.invoke(new Api.channels.DeleteMessages({ channel: groupId, id: ids }))
    ).catch(() => {});
  } catch {}
}

export async function loadDiskIndex(groupId: string): Promise<DiskIndex> {
  await ensureDb(groupId);
  const cached = getCachedDiskIndex(groupId);
  if (cached) return cached;
  if (isDiskDbEmpty()) {
    const empty = emptyIndex(readMeta(groupId)?.indexMessageId ?? 0);
    setCachedDiskIndex(groupId, empty);
    return empty;
  }
  const index = rowsToIndex(groupId);
  setCachedDiskIndex(groupId, index);
  return index;
}

async function backupDbToTelegram(groupId: string): Promise<void> {
  const client = await getTelegramClient();
  const dbBuffer = fs.readFileSync(getDiskDbPath());
  const customFile = new CustomFile(INDEX_FILENAME, dbBuffer.length, '', dbBuffer);
  const fileHandle = await client.uploadFile({ file: customFile, workers: 1, maxBufferSize: dbBuffer.length + 1 });
  const previous = readMeta(groupId);
  if (previous?.indexMessageId) {
    try {
      await client.invoke(new Api.channels.DeleteMessages({ channel: groupId, id: [previous.indexMessageId] }));
    } catch {}
  }

  const sent = await client.sendFile(groupId, {
    file: fileHandle,
    caption: INDEX_CAPTION,
    forceDocument: true,
    attributes: [new Api.DocumentAttributeFilename({ fileName: INDEX_FILENAME })],
  });

  const indexMessageId = (sent as any).id;
  writeMeta(groupId, { indexMessageId });
}

export async function backupCurrentDiskDb(groupId: string): Promise<void> {
  await backupDbToTelegram(groupId);
}

export async function saveDiskIndex(index: DiskIndex, groupId: string): Promise<void> {
  const rows = diskIndexToRows(groupId, index);
  replaceGroupItems(groupId, rows);
  syncBookSearchIndexBestEffort(groupId);
  setCachedDiskIndex(groupId, index);
  await backupDbToTelegram(groupId);
}

export async function getOrCreateDiskIndex(groupId: string): Promise<DiskIndex> {
  await ensureDb(groupId);
  return loadDiskIndex(groupId);
}

export async function rebuildDiskIndex(groupId: string): Promise<DiskIndex> {
  const client = await getTelegramClient();
  const fetched: any[] = [];
  for await (const msg of client.iterMessages(groupId, { waitTime: 1 })) {
    fetched.push(msg);
  }

  const existingIndexIds: number[] = [];
  for (const msg of fetched as any[]) {
    try {
      if (msg.message) {
        const parsed = JSON.parse(msg.message);
        if (parsed?.type === 'disk-index-db') existingIndexIds.push(msg.id);
      }
    } catch {}
  }

  const knownIndexId = readMeta(groupId)?.indexMessageId ?? (existingIndexIds[0] ?? 0);
  const index: DiskIndex = {
    version: 1,
    updatedAt: Date.now(),
    indexMessageId: knownIndexId,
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
            tags: metadata.tags,
            isBroken: Boolean(metadata.isBroken),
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
          tags: metadata.tags,
          isBroken: Boolean(metadata.isBroken),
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

  const allPaths = Object.keys(index.items).filter(p => p !== '/');
  for (const filePath of allPaths) {
    const parts = filePath.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const parentPath = i === 0 ? '/' : '/' + parts.slice(0, i).join('/');
      const folderName = parts[i];
      if (!folderName) continue;
      if (!index.items[parentPath]) index.items[parentPath] = [];
      const parentBucket = index.items[parentPath];
      if (!parentBucket) continue;
      const alreadyExists = parentBucket.some(item => item.type === 'folder' && item.name === folderName);
      if (!alreadyExists) {
        const virtualId = -Math.abs((parentPath + '/' + folderName).split('').reduce((h, c) => (Math.imul(31, h) + c.charCodeAt(0)) | 0, 0)) - 1;
        parentBucket.push({ id: virtualId, type: 'folder', name: folderName, path: parentPath, date: 0 });
      }
    }
  }

  replaceGroupItems(groupId, Object.values(index.items).flat());
  syncBookSearchIndexBestEffort(groupId);
  setCachedDiskIndex(groupId, index);
  await backupDbToTelegram(groupId);
  return index;
}

function syncBookSearchIndexBestEffort(groupId: string): void {
  try {
    syncBookSearchIndex(groupId);
  } catch (error) {
    logger.warn('Book search index sync failed after disk index replace', {
      groupId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
