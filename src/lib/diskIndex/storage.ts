import fs from 'fs';
import path from 'path';
import { getTelegramClient } from '@/lib/telegram/client';
import { telegramPriorityStorage } from '@/lib/telegram/queue';
import { gunzipSync, gzipSync } from 'zlib';
import { CustomFile } from '@/lib/telegram/gramjs';
import { Api } from 'telegram';
import type { DiskIndex, DiskIndexItem, DiskIndexMeta } from './types';
import {
  diskIndexToRows,
  ensureDiskDb,
  getDiskMeta,
  clearGroupRows,
  listAllGroupRows,
  listGroupFavorites,
  restoreGroupSnapshot,
  isDiskDbEmpty,
  isGroupDbEmpty,
  replaceGroupItems,
  restoreEnrichedMetadata,
  snapshotEnrichedMetadata,
  rowsToDiskIndex,
  setDiskMeta,
  insertRebuildChunk,
  processRebuildChunks,
  upsertItems,
  collectMessageIdsForItems,
  ensureGroupFolderRows,
} from './db';
import Database from 'better-sqlite3';
import { listExpired, purgeByIds } from './operations';
import { syncBookSearchIndex } from '@/lib/books/indexer';
import { createLogger } from '@/lib/logger';
import { getRebuildCheckpoint, getRebuildStatus, markRebuildStopped, setRebuildStatus, clearRebuildStatus, type RebuildStatus } from './rebuildStatus';
import { getDataDir } from '@/lib/paths';
import { processSingleton } from '@/lib/core/processSingleton';

const DATA_DIR = getDataDir();
const INDEX_CAPTION = JSON.stringify({ type: 'disk-index-db' });
const INDEX_FILENAME = 'disk.db';
const logger = createLogger('disk-index-storage');

function sanitizeGroupId(groupId: string): string {
  return groupId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function metaFile(groupId: string): string {
  return path.join(DATA_DIR, `disk-index-meta-${sanitizeGroupId(groupId)}.json`);
}

async function readMeta(groupId: string): Promise<DiskIndexMeta | null> {
  const legacyMeta = path.join(DATA_DIR, 'disk-index-meta.json');
  const file = metaFile(groupId);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (fs.existsSync(legacyMeta)) {
      const meta = JSON.parse(fs.readFileSync(legacyMeta, 'utf-8'));
      await writeMeta(groupId, meta);
      return meta;
    }
  } catch {}
  return getDiskMeta(groupId);
}

async function writeMeta(groupId: string, meta: DiskIndexMeta): Promise<void> {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = metaFile(groupId);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
  await setDiskMeta(groupId, meta.indexMessageId);
}

function emptyIndex(indexMessageId: number): DiskIndex {
  return { version: 1, updatedAt: Date.now(), indexMessageId, items: { '/': [] } };
}

// Process-wide (see processSingleton): an invalidation from one route has to
// reach the copy another route reads.
const diskIndexCache = processSingleton('diskIndexCache', () => new Map<string, { index: DiskIndex; updatedAt: number }>());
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

async function rowsToIndex(groupId: string): Promise<DiskIndex> {
  const rows = await listAllGroupRows(groupId);
  const meta = await readMeta(groupId);
  return rowsToDiskIndex(groupId, rows, meta?.indexMessageId ?? 0);
}

async function restoreDbFromTelegram(groupId: string, dbMessage?: any): Promise<boolean> {
  const client = await getTelegramClient();
  if (!dbMessage) {
    const messages = await client.getMessages(groupId, { limit: 1000 });
    dbMessage = (messages as any[]).find(msg => {
      try {
        return msg.message && JSON.parse(msg.message)?.type === 'disk-index-db';
      } catch {
        return false;
      }
    });
  }

  if (!dbMessage?.media) return false;

  const downloaded = await client.downloadMedia(dbMessage, {}) as Buffer | null;
  if (!downloaded) return false;
  const buffer = Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded as any);

  try {
    const snapshot = await readGroupSnapshot(groupId, buffer);
    if (!snapshot) {
      logger.error('Restored payload is neither a snapshot nor a database file', { groupId });
      return false;
    }

    const result = await restoreGroupSnapshot(groupId, snapshot.items, snapshot.favorites);
    if (result.merged) {
      // A snapshot holding fewer live rows than we do is behind us: it predates
      // work that only exists here, such as files a backup run copied before it
      // was interrupted. Replacing wholesale would throw that away and the
      // files would be uploaded to Telegram a second time.
      logger.warn('Restored index had fewer rows than the local one, merged instead of replacing', {
        groupId,
        localCount: result.localCount,
        remoteCount: result.remoteCount,
      });
    }
    await writeMeta(groupId, { indexMessageId: dbMessage.id });
    return true;
  } catch (err) {
    logger.error('Failed to restore index snapshot', { groupId, message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** The magic bytes every SQLite file begins with. */
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'latin1');

/**
 * Reads a backup payload, in either of the two shapes it can take.
 *
 * The current one is a gzipped JSON snapshot of the group — a few megabytes
 * where the old one was the whole SQLite file at sixty-six, which took eight
 * minutes to upload. Older backups are still that file, and they are the only
 * copy that exists until the next backup runs, so they are still read here.
 */
async function readGroupSnapshot(
  groupId: string,
  buffer: Buffer,
): Promise<{ items: any[]; favorites: any[] } | null> {
  if (buffer.subarray(0, SQLITE_MAGIC.length).equals(SQLITE_MAGIC)) {
    const tmpPath = path.join(DATA_DIR, `restore-${sanitizeGroupId(groupId)}.tmp.db`);
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(tmpPath, buffer);
    try {
      const legacy = new Database(tmpPath, { readonly: true });
      try {
        const items = legacy.prepare('SELECT * FROM items WHERE group_id = ?').all(groupId) as any[];
        let favorites: any[] = [];
        try {
          favorites = legacy.prepare('SELECT * FROM favorites WHERE group_id = ?').all(groupId) as any[];
        } catch {
          // Old enough not to have the table at all.
        }
        return { items, favorites };
      } finally {
        legacy.close();
      }
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }

  try {
    const json = gunzipSync(buffer).toString('utf-8');
    const parsed = JSON.parse(json) as { items?: any[]; favorites?: any[] };
    if (!Array.isArray(parsed.items)) return null;
    return { items: parsed.items, favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [] };
  } catch {
    return null;
  }
}

const lastCheckedTelegram = processSingleton('lastCheckedTelegram', () => new Map<string, number>());
const TELEGRAM_CHECK_INTERVAL_MS = 60_000; // 1 minute cache

// The freshness probe is an optimisation: the authoritative index already sits
// in the local db. It must never be able to hold a page request open, so it is
// bounded and its failures are throttled exactly like its successes — otherwise
// a broken session (e.g. a revoked auth key) makes every single request pay the
// full connect timeout, and the whole UI hangs while the data is right there.
const TELEGRAM_CHECK_TIMEOUT_MS = 15_000;
// Backoff after a failed probe. Longer than the success interval on purpose:
// while Telegram is unusable every attempt costs the full timeout, and the
// local index stays perfectly serviceable in the meantime.
const TELEGRAM_CHECK_BACKOFF_MS = 5 * 60_000;
const telegramCheckBackoffUntil = processSingleton('telegramCheckBackoffUntil', () => new Map<string, number>());

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms).unref?.()
    ),
  ]);
}

async function ensureDb(groupId: string): Promise<void> {
  await ensureDiskDb();

  const now = Date.now();
  const lastChecked = lastCheckedTelegram.get(groupId) ?? 0;
  const hasLocalIndex = !await isGroupDbEmpty(groupId);

  // If we have a local index and we checked Telegram recently, skip checking.
  if (hasLocalIndex && (now - lastChecked < TELEGRAM_CHECK_INTERVAL_MS)) {
    autoPurgeExpired(groupId);
    return;
  }

  // Same, while a previous probe is still in its failure backoff.
  if (hasLocalIndex && now < (telegramCheckBackoffUntil.get(groupId) ?? 0)) {
    autoPurgeExpired(groupId);
    return;
  }

  // Otherwise, we perform a check against Telegram to see if there is a newer index.
  let dbMessage: any = null;
  let clientFetched = false;

  try {
    dbMessage = await withTimeout((async () => {
      const client = await getTelegramClient();

      // Warm up the entity cache if the group ID is not in the client's cache.
      // This avoids CHANNEL_INVALID errors on cold starts.
      try {
        await client.getEntity(groupId);
      } catch {
        logger.info(`Warming up entity cache for group ${groupId}...`);
        await client.getDialogs({}).catch(() => {});
      }

      const findIndexMessage = (messages: any[]) => messages.find(msg => {
        try {
          return msg.message && JSON.parse(msg.message)?.type === 'disk-index-db';
        } catch {
          return false;
        }
      });

      // Try the latest 100 messages first (99% of the time the index message is
      // near the top), then widen to 1000.
      const recent = await client.getMessages(groupId, { limit: 100 });
      return findIndexMessage(recent as any[])
        ?? findIndexMessage(await client.getMessages(groupId, { limit: 1000 }) as any[])
        ?? null;
    })(), TELEGRAM_CHECK_TIMEOUT_MS, 'Telegram index check');

    clientFetched = true;
    lastCheckedTelegram.set(groupId, now);
    telegramCheckBackoffUntil.delete(groupId);
  } catch (err) {
    logger.warn('Failed to fetch index messages from Telegram', {
      groupId,
      message: err instanceof Error ? err.message : String(err),
      servingLocalIndex: hasLocalIndex,
    });
    // Without a backoff the next request repeats the whole (possibly very slow)
    // failure, so a dead session stalls every page load even though the index
    // is sitting in the local db.
    telegramCheckBackoffUntil.set(groupId, now + TELEGRAM_CHECK_BACKOFF_MS);
  }

  // If we successfully checked Telegram
  if (clientFetched) {
    const localMeta = await readMeta(groupId);
    const localIndexMsgId = localMeta?.indexMessageId ?? 0;

    if (dbMessage) {
      // Message ids inside a channel only ever grow, so a snapshot newer than
      // ours always carries a larger id. Restoring on any difference also
      // pulled in *older* snapshots — which is how a run that copied thousands
      // of files, but died before uploading a fresh snapshot, had all of its
      // work replaced by a months-old index on the next page load.
      if (dbMessage.id > localIndexMsgId) {
        logger.info('New index found on Telegram, restoring/merging', { groupId, localIndexMsgId, remoteIndexMsgId: dbMessage.id });
        await restoreDbFromTelegram(groupId, dbMessage);
      } else if (dbMessage.id < localIndexMsgId) {
        logger.warn('Telegram index is older than the local one, keeping local', { groupId, localIndexMsgId, remoteIndexMsgId: dbMessage.id });
      }
    } else {
      // No index message found on Telegram. If we don't have a local index either, we rebuild it.
      if (!hasLocalIndex) {
        const legacy = await readMeta(groupId);
        if (!legacy) {
          logger.info('No index found on Telegram or locally. Rebuilding index...', { groupId });
          await rebuildDiskIndex(groupId);
        }
      }
    }
  } else {
    // If we failed to talk to Telegram (e.g. network error) but we have no local index,
    // we have no choice but to throw or let it run. But let's only throw if we don't have a local index.
    if (!hasLocalIndex) {
      throw new Error(`Failed to initialize index for group ${groupId}: Telegram is unreachable and no local cache exists.`);
    }
  }

  autoPurgeExpired(groupId);
}

/**
 * Groups with a purge under way. ensureDb runs on every request and starts a
 * purge each time; without this, every page load during one slow purge listed
 * the same expired rows and sent the same deleteMessages again. Process-wide
 * (see processSingleton), or each copy of this module would run its own.
 */
const autoPurgeInFlight = processSingleton('indexAutoPurgeInFlight', () => new Set<string>());

/**
 * Removes trash that has run out its thirty days.
 *
 * The order is Telegram first, index rows second, and it used to be the other
 * way round. Deleting the rows first meant that any failure here left the files
 * in Telegram with nothing pointing at them — invisible, unfindable, and still
 * occupying the group's capacity. That mattered little while capacity was
 * notional; it matters now that personal quotas are carved out of it. Rows last
 * makes a failed purge simply happen again on the next attempt.
 *
 * The ids are also expanded to every message behind each row before anything is
 * deleted, which can only be done while the rows still exist: a chunked file
 * keeps its parts in `chunk_ids`, and deleting its row id alone abandoned all of
 * them but the first.
 */
function autoPurgeExpired(groupId: string): void {
  if (autoPurgeInFlight.has(groupId)) return;
  autoPurgeInFlight.add(groupId);
  void purgeExpiredOnce(groupId).finally(() => autoPurgeInFlight.delete(groupId));
}

async function purgeExpiredOnce(groupId: string): Promise<void> {
  let rows = 0;
  let messages = 0;
  try {
    const ids = await listExpired(groupId);
    if (ids.length === 0) return;
    rows = ids.length;

    const messageIds = await collectMessageIdsForItems(groupId, ids);
    messages = messageIds.length;

    await telegramPriorityStorage.run('low', async () => {
      // A trashed placeholder folder has no message; asking Telegram to delete
      // nothing is a wasted round trip at best.
      if (messageIds.length > 0) {
        const client = await getTelegramClient();
        await client.deleteMessages(groupId, messageIds, { revoke: true });
      }
      await purgeByIds(groupId, ids);
    });
  } catch (error) {
    // Not rethrown: purging is a background chore and must not break the page
    // load that triggered it. The rows stay in the trash, so the next attempt
    // picks them up again.
    logger.warn('Failed to purge expired items', {
      groupId,
      rows,
      messages,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Make sure the group's index is present and current, without materialising it.
 * Callers that read through SQL — folder listings, counts — want this rather
 * than loadDiskIndex(), which builds every row of the group into memory.
 */
export async function ensureDiskIndexReady(groupId: string): Promise<void> {
  await ensureDb(groupId);
}

export async function loadDiskIndex(groupId: string): Promise<DiskIndex> {
  await ensureDb(groupId);
  const cached = getCachedDiskIndex(groupId);
  if (cached) return cached;
  if (await isDiskDbEmpty()) {
    const empty = emptyIndex((await readMeta(groupId))?.indexMessageId ?? 0);
    setCachedDiskIndex(groupId, empty);
    return empty;
  }
  const index = await rowsToIndex(groupId);
  setCachedDiskIndex(groupId, index);
  return index;
}

/**
 * One snapshot upload per group at a time, whoever asks for it. The debounced
 * runner had its own in-flight flag, but saveDiskIndex, the backup runner and
 * the scripts called straight through: two uploads deleted the same previous
 * message, both sent, and the loser was left in the group as a stray file.
 */
const snapshotChains = processSingleton('indexSnapshotChains', () => new Map<string, Promise<void>>());

function backupDbToTelegram(groupId: string, options: { duringRebuild?: boolean } = {}): Promise<void> {
  const previous = snapshotChains.get(groupId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => uploadIndexSnapshot(groupId, options));
  snapshotChains.set(groupId, next);
  void next.finally(() => {
    if (snapshotChains.get(groupId) === next) snapshotChains.delete(groupId);
  }).catch(() => {});
  return next;
}

async function uploadIndexSnapshot(groupId: string, options: { duringRebuild?: boolean }): Promise<void> {
  // While a rebuild of this group is unfinished — running, or died half way —
  // its rows are a partial index. Uploading them would replace the last good
  // snapshot in Telegram with that, and the snapshot is what a restore reads.
  const checkpoint = getRebuildCheckpoint();
  if (!options.duringRebuild && checkpoint?.groupId === groupId) {
    logger.warn('Index snapshot skipped: a rebuild of this group has not finished', { groupId });
    return;
  }

  const client = await getTelegramClient();
  // One group, compressed: a few megabytes instead of the sixty-six the whole
  // database file weighed, which took eight minutes to push through Telegram
  // and covered every group whether or not it had changed.
  const payload = gzipSync(Buffer.from(JSON.stringify({
    version: 2,
    groupId,
    createdAt: Date.now(),
    items: await listAllGroupRows(groupId),
    favorites: await listGroupFavorites(groupId),
  }), 'utf-8'));
  const customFile = new CustomFile(INDEX_FILENAME, payload.length, '', payload);
  const previous = await readMeta(groupId);

  // The file goes to sendFile whole rather than being uploaded separately and
  // handed over as a reference: gramJS refused the reference with "Could not
  // create buffer from file", and the index backup had been failing silently
  // ever since — a hundred times over, by the log.
  const sent = await client.sendFile(groupId, {
    file: customFile,
    caption: INDEX_CAPTION,
    forceDocument: true,
    workers: 1,
    attributes: [new Api.DocumentAttributeFilename({ fileName: INDEX_FILENAME })],
  });

  const indexMessageId = (sent as any).id;
  await writeMeta(groupId, { indexMessageId });

  // The old snapshot goes only once the new one is in place and recorded. It
  // used to be deleted first, so a failed send left the group with no snapshot
  // at all and the meta pointing at a message that no longer existed.
  if (previous?.indexMessageId && previous.indexMessageId !== indexMessageId) {
    try {
      await client.deleteMessages(groupId, [previous.indexMessageId], { revoke: true });
    } catch (error) {
      logger.warn('Previous index snapshot could not be deleted', {
        groupId, messageId: previous.indexMessageId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export async function backupCurrentDiskDb(groupId: string): Promise<void> {
  await backupDbToTelegram(groupId);
}

export async function saveDiskIndex(index: DiskIndex, groupId: string): Promise<void> {
  const rows = diskIndexToRows(groupId, index);
  await replaceGroupItems(groupId, rows);
  await syncBookSearchIndexBestEffort(groupId);
  // Dropped rather than replaced with `index`: folders it invented for display
  // were written with sequence ids, not the hash ids it still carries.
  invalidateDiskIndexCache(groupId);
  await backupDbToTelegram(groupId);
}

export async function getOrCreateDiskIndex(groupId: string): Promise<DiskIndex> {
  await ensureDb(groupId);
  return loadDiskIndex(groupId);
}

export async function rebuildDiskIndex(groupId: string, full = false): Promise<DiskIndex> {
  return telegramPriorityStorage.run('low', async () => {
    // Carry an unfinished rebuild's checkpoint into this one. The status used to
    // be overwritten here, without it, before _rebuildDiskIndex looked for it —
    // and cleared in a `finally` on failure too — so the resume path below could
    // never run, and a failed rebuild started again from an emptied group.
    const previous = getRebuildCheckpoint();
    const resumable = !full && previous?.groupId === groupId && typeof previous.lastProcessedMessageId === 'number';
    setRebuildStatus({
      rebuilding: true,
      startedAt: Date.now(),
      groupId,
      full: resumable ? previous.full === true : full,
      ...(resumable ? { lastProcessedMessageId: previous.lastProcessedMessageId } : {}),
    });
    // Everything below rewrites the group's rows from what the messages say.
    // Metadata the book indexer read out of the files lives only in the index,
    // so without this a rebuild would quietly undo hours of extraction.
    const enriched = await snapshotEnrichedMetadata(groupId);
    try {
      const index = await _rebuildDiskIndex(groupId, full);
      const restored = await restoreEnrichedMetadata(groupId, enriched);
      if (restored > 0) logger.info('Restored extracted metadata after rebuild', { groupId, books: enriched.length, restored });
      clearRebuildStatus();
      return index;
    } catch (error) {
      markRebuildStopped();
      throw error;
    }
  });
}

async function _rebuildDiskIndex(groupId: string, full = false): Promise<DiskIndex> {
  const client = await getTelegramClient();
  
  // Check if we can resume from a checkpoint
  const status = getRebuildStatus();
  const isResume = !full && status && status.groupId === groupId && typeof status.lastProcessedMessageId === 'number';
  const startFromId = isResume ? status.lastProcessedMessageId : undefined;
  const isChronological = isResume ? !!status.full : full;

  // Prove the group is actually readable before dropping anything. The delete
  // below used to run first, so a rebuild of a group the signed-in account
  // cannot reach — a different account, a group it was never added to, and
  // Telegram answers CHANNEL_INVALID — emptied the index and left nothing to
  // put back. Failing here costs a round trip and keeps the rows.
  try {
    // A freshly signed-in session has an empty entity cache and cannot resolve
    // a channel by id alone — it answers "Could not find the input entity"
    // even for a group the account belongs to. Listing dialogs populates the
    // cache, exactly as ensureDb() does before its own first call.
    try {
      await withTimeout(client.getEntity(groupId), 30_000, `rebuild getEntity ${groupId}`);
    } catch {
      logger.info('Warming up entity cache before rebuild', { groupId });
      await withTimeout(client.getDialogs({}), 60_000, `rebuild getDialogs ${groupId}`).catch(() => {});
    }

    await withTimeout(client.getMessages(groupId, { limit: 1 }), 60_000, `rebuild preflight ${groupId}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('Rebuild aborted: group is not readable, index left untouched', { groupId, message });
    throw new Error(
      `Cannot rebuild the index for group ${groupId}: it is unreachable for the signed-in Telegram account (${message}). ` +
      `The existing index has been left untouched.`,
    );
  }

  if (!isResume) {
    // Clear existing index records for this group
    await clearGroupRows(groupId);
    invalidateDiskIndexCache(groupId);
  }

  const existingIndexIds: number[] = [];
  try {
    const messages = await client.getMessages(groupId, { limit: 100 });
    for (const msg of messages as any[]) {
      if (msg.message) {
        try {
          const parsed = JSON.parse(msg.message);
          if (parsed?.type === 'disk-index-db') existingIndexIds.push(msg.id);
        } catch {}
      }
    }
  } catch {}

  const knownIndexId = (await readMeta(groupId))?.indexMessageId ?? (existingIndexIds[0] ?? 0);

  let lastProcessedId = startFromId;
  const batchSize = 500;

  if (isChronological) {
    logger.info(
      isResume
        ? `Resuming chronological index rebuild from message ID ${startFromId}`
        : 'Starting fresh chronological index rebuild (from the first message)',
      { groupId }
    );

    const iterator = client.iterMessages(groupId, {
      reverse: true,
      ...(startFromId !== undefined ? { offsetId: startFromId } : { offsetId: 0 }),
    });

    let itemsToInsert: DiskIndexItem[] = [];

    for await (const msg of iterator as any) {
      lastProcessedId = msg.id;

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
        itemsToInsert.push({ id: msg.id, type: 'folder', name: metadata.name, path: bucket, date: msg.date, owner: metadata.owner });
      } else if (msg.media && (msg.media.document || msg.media.photo)) {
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
          await insertRebuildChunk(groupId, {
            uploadId: metadata.uploadId,
            chunkIndex: metadata.chunkIndex ?? 0,
            msgId: msg.id,
            filename: metadata.originalFilename || metadata.filename,
            path: metadata.path,
            size: metadata.originalSize || size,
            mimeType: metadata.mimeType || mimeType,
            date: msg.date,
            description: metadata.description,
            author: metadata.author,
            year: metadata.year,
            coverUrl: metadata.coverUrl,
            category: metadata.category,
            tags: metadata.tags,
            owner: metadata.owner,
            isBroken: Boolean(metadata.isBroken),
            sourceGroupId: metadata.sourceGroupId,
            sourceMessageId: metadata.sourceMessageId,
            totalChunks: metadata.totalChunks
          });
        } else {
          itemsToInsert.push({
            id: msg.id,
            type: 'file',
            filename: metadata.filename,
            path: metadata.path,
            description: metadata.description,
            author: metadata.author,
            year: metadata.year,
            coverUrl: metadata.coverUrl,
            category: metadata.category,
            tags: metadata.tags,
            owner: metadata.owner,
            isBroken: Boolean(metadata.isBroken),
            // The backup link, when the caption carries one. Copies written
            // before it was added have none, and those rows stay linkless.
            ...(typeof metadata.sourceGroupId === 'string' ? { sourceGroupId: metadata.sourceGroupId } : {}),
            ...(typeof metadata.sourceMessageId === 'number' ? { sourceMessageId: metadata.sourceMessageId } : {}),
            size,
            date: msg.date,
            mimeType
          });
        }
      }

      if (itemsToInsert.length >= batchSize) {
        await upsertItems(groupId, itemsToInsert);
        itemsToInsert = [];

        // Save checkpoint
        const statusObj: RebuildStatus = {
          rebuilding: true,
          startedAt: status?.startedAt ?? Date.now(),
          groupId,
          full: true,
        };
        if (typeof lastProcessedId === 'number') {
          statusObj.lastProcessedMessageId = lastProcessedId;
        }
        setRebuildStatus(statusObj);

        // Short pause to be gentle on Telegram
        await new Promise(r => setTimeout(r, 100));
      }
    }

    if (itemsToInsert.length > 0) {
      await upsertItems(groupId, itemsToInsert);
    }

  } else {
    let hasMore = true;

    logger.info(isResume ? `Resuming index rebuild from message ID ${startFromId}` : 'Starting fresh index rebuild', { groupId });

    while (hasMore) {
      let messages: any[] = [];
      try {
        messages = await client.getMessages(groupId, {
          limit: batchSize,
          ...(lastProcessedId !== undefined ? { maxId: lastProcessedId } : {})
        });
      } catch (err) {
        logger.warn('Error fetching messages during rebuild, saving checkpoint', { groupId, lastProcessedId, err });
        throw err;
      }

      if (messages.length === 0) {
        hasMore = false;
        break;
      }

      const itemsToInsert: DiskIndexItem[] = [];

      for (const msg of messages) {
        lastProcessedId = msg.id;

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
          itemsToInsert.push({ id: msg.id, type: 'folder', name: metadata.name, path: bucket, date: msg.date, owner: metadata.owner });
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
            await insertRebuildChunk(groupId, {
              uploadId: metadata.uploadId,
              chunkIndex: metadata.chunkIndex ?? 0,
              msgId: msg.id,
              filename: metadata.originalFilename || metadata.filename,
              path: metadata.path,
              size: metadata.originalSize || size,
              mimeType: metadata.mimeType || mimeType,
              date: msg.date,
              description: metadata.description,
              author: metadata.author,
              year: metadata.year,
              coverUrl: metadata.coverUrl,
              category: metadata.category,
              tags: metadata.tags,
              owner: metadata.owner,
              isBroken: Boolean(metadata.isBroken),
              sourceGroupId: metadata.sourceGroupId,
              sourceMessageId: metadata.sourceMessageId,
              totalChunks: metadata.totalChunks
            });
          } else {
            itemsToInsert.push({
              id: msg.id,
              type: 'file',
              filename: metadata.filename,
              path: metadata.path,
              description: metadata.description,
              author: metadata.author,
              year: metadata.year,
              coverUrl: metadata.coverUrl,
              category: metadata.category,
              tags: metadata.tags,
              owner: metadata.owner,
              isBroken: Boolean(metadata.isBroken),
              ...(typeof metadata.sourceGroupId === 'string' ? { sourceGroupId: metadata.sourceGroupId } : {}),
              ...(typeof metadata.sourceMessageId === 'number' ? { sourceMessageId: metadata.sourceMessageId } : {}),
              size,
              date: msg.date,
              mimeType
            });
          }
        }
      }

      if (itemsToInsert.length > 0) {
        await upsertItems(groupId, itemsToInsert);
      }

      // Save checkpoint
      const statusObj: RebuildStatus = {
        rebuilding: true,
        startedAt: status?.startedAt ?? Date.now(),
        groupId,
      };
      if (typeof lastProcessedId === 'number') {
        statusObj.lastProcessedMessageId = lastProcessedId;
      }
      setRebuildStatus(statusObj);

      // Short pause to be gentle on Telegram
      await new Promise(r => setTimeout(r, 100));
    }
  }

  // Once all messages are indexed, group and merge chunked files from rebuild_chunks
  logger.info('Processing chunked files from rebuild_chunks...', { groupId });
  const incompleteUploads = await processRebuildChunks(groupId);
  if (incompleteUploads.length > 0) {
    // Their parts stay in the group; they are just not presented as files.
    logger.warn('Rebuild left out chunked uploads with missing parts', {
      groupId,
      count: incompleteUploads.length,
      uploads: incompleteUploads.slice(0, 20),
    });
  }

  // Folder rows for every path the rebuilt rows sit at. This used to build the
  // in-memory index and write it back wholesale, hash-id folders included —
  // which is how colliding ids reached the table. The rows are already written;
  // only the missing folders are, and with sequence ids.
  const folders = await ensureGroupFolderRows(groupId);
  if (folders.created > 0 || folders.revived > 0) {
    logger.info('Created folder rows the rebuilt index needed', { groupId, ...folders });
  }
  const index = await rowsToIndex(groupId);
  index.indexMessageId = knownIndexId;

  // Sync to search index
  await syncBookSearchIndexBestEffort(groupId);
  setCachedDiskIndex(groupId, index);

  // Backup database to Telegram — the one snapshot allowed while the rebuild's
  // checkpoint still exists, because this is the rebuild completing.
  await backupDbToTelegram(groupId, { duringRebuild: true });

  return index;
}

/** The rebuild has already succeeded by the time this runs; a search index
 *  that lags behind it is worth a warning, not a failed request. */
async function syncBookSearchIndexBestEffort(groupId: string): Promise<void> {
  try {
    await syncBookSearchIndex(groupId);
  } catch (error) {
    logger.warn('Book search index sync failed after disk index replace', {
      groupId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

const backupTimers = processSingleton('indexBackupTimers', () => new Map<string, ReturnType<typeof setTimeout>>());
const backupDeferredSince = processSingleton('indexBackupDeferredSince', () => new Map<string, number>());
const backupInFlight = processSingleton('indexBackupInFlight', () => new Set<string>());

const INDEX_BACKUP_DEBOUNCE_MS = 10_000;

// Ceiling on the debounce above. A plain debounce is re-armed by every write,
// so a steady stream of them — a backup run copying thousands of files, a bulk
// import — pushes the upload back indefinitely and the snapshot never reaches
// Telegram. A crash or restart then rolls the index back to whatever was
// uploaded last, losing every row written since. Past this ceiling the upload
// happens regardless of how busy the group still is.
const INDEX_BACKUP_MAX_DEFER_MS = 5 * 60_000;

function runIndexBackup(groupId: string): void {
  backupTimers.delete(groupId);
  backupDeferredSince.delete(groupId);

  // The upload reads the whole disk.db and pushes it through Telegram, which
  // can easily outlast the next ceiling. Starting a second one on top of it
  // would waste the connection and race over the index message id.
  if (backupInFlight.has(groupId)) {
    logger.info('Disk DB backup already running, re-queueing', { groupId });
    queueIndexBackup(groupId);
    return;
  }

  logger.info('Starting debounced disk DB backup to Telegram...', { groupId });
  backupInFlight.add(groupId);
  telegramPriorityStorage.run('low', () => {
    backupCurrentDiskDb(groupId)
      .catch(err => {
        logger.error('Debounced disk DB backup failed', {
          groupId,
          message: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        backupInFlight.delete(groupId);
      });
  });
}

export function queueIndexBackup(groupId: string): void {
  const now = Date.now();
  const deferredSince = backupDeferredSince.get(groupId) ?? now;
  backupDeferredSince.set(groupId, deferredSince);

  const existing = backupTimers.get(groupId);
  if (existing) {
    clearTimeout(existing);
  }

  const deferBudgetLeft = INDEX_BACKUP_MAX_DEFER_MS - (now - deferredSince);
  const delay = Math.max(0, Math.min(INDEX_BACKUP_DEBOUNCE_MS, deferBudgetLeft));

  backupTimers.set(groupId, setTimeout(() => runIndexBackup(groupId), delay));
}
