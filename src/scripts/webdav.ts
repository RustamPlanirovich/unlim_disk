/**
 * Custom WebDAV server for macOS Finder compatibility.
 *
 * Built with raw Node.js http module because the `webdav-server` npm library
 * produces responses that macOS Finder rejects. This implementation generates
 * the exact XML and headers that Finder expects.
 *
 * Delegates all storage operations to the Next.js API.
 *
 * Configuration (via environment variables – see .env.local.example):
 *   PORT             – Next.js app port          (default: 4010)
 *   WEBDAV_PORT      – this server's port         (default: 1900)
 *   WEBDAV_API_BASE  – full Next.js API base URL  (overrides PORT)
 *   WEBDAV_SECRET    – shared secret for API auth (REQUIRED)
 *
 * Trust boundary: this process runs locally (127.0.0.1) and authenticates
 * to the Next.js API via X-WebDAV-Secret instead of user session cookies.
 * See src/lib/webdav/config.ts for the full trust-boundary documentation.
 *
 * Behaviour worth knowing before changing anything here:
 *
 *  - Disk. Listings come from /api/files without a groupId, i.e. from the
 *    active disk, and that answer names the disk it read. Every write into a
 *    folder (upload, new folder) goes to the disk its listing named, and every
 *    write about an item (delete, move) to the item's own `groupId` —
 *    /api/delete and /api/move refuse a request without one.
 *  - Names. Request paths are decoded once per segment and compared in NFC;
 *    of several same-name items in a folder the newest one is the one shown,
 *    read, moved and deleted. See src/lib/webdav/names.ts.
 *  - PUT. The body is streamed to a temporary file under data/tmp (never the
 *    system temp dir, which is a RAM-backed tmpfs on the production host, and
 *    never a Buffer), then uploaded from that file: in one request up to
 *    10 MB, above that in chunks, exactly as the browser does — so files
 *    larger than the app's 450 MB request limit go through. A PUT to an
 *    existing name replaces it: the new file is uploaded first and only after
 *    that succeeded are the earlier files of that name in that folder deleted.
 *    At most MAX_SPOOLED_PUTS bodies are on disk at once; further PUTs are not
 *    read until a slot frees up, which holds the client back through TCP.
 *  - Writes that create Telegram messages (uploads, new folders) run one at a
 *    time with a short pause between them, as before, so a Finder copy of a
 *    thousand files does not hit Telegram's flood limits.
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { exec } from 'child_process';
import os from 'os';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'stream/web';
import {
  API_BASE,
  WEBDAV_PORT as PORT,
  WEBDAV_SECRET,
  WEBDAV_SECRET_HEADER,
} from '../lib/webdav/config';
import { dataPath } from '../lib/paths';
import { getMimeType } from '../lib/files/fileTypes';
import { createLimiter } from '../lib/webdav/limiter';
import {
  encodeHref,
  findAllByName,
  isJunkName,
  itemName,
  parseDavPath,
  pickByName,
  visibleItems,
  type DavPath,
} from '../lib/webdav/names';
import { DIRECT_UPLOAD_MAX_BYTES, getUploadChunkSize, planChunks } from '../lib/webdav/uploadPlan';

// ─── Startup guard ────────────────────────────────────────────────────────────
if (!WEBDAV_SECRET) {
  console.error(
    '[WebDAV] WEBDAV_SECRET is not set.\n' +
    '  Add WEBDAV_SECRET=<random string> to your .env.local file.\n' +
    '  Without it the WebDAV server cannot authenticate to the Next.js API.',
  );
  process.exit(1);
}

/** Headers attached to every outbound request to the Next.js API. */
function apiHeaders(extra?: Record<string, string>): Record<string, string> {
  return { [WEBDAV_SECRET_HEADER]: WEBDAV_SECRET, ...extra };
}

const UPLOAD_DELAY_MS = 500;  // pause between Telegram writes while more are waiting
const WEBDAV_UPLOAD_RETRIES = 2;
const FINALIZE_RETRIES = 3;
/** PUT bodies that may sit on disk at the same time (being received or waiting to upload). */
const MAX_SPOOLED_PUTS = 4;

/**
 * Where PUT bodies are spooled. Under the app's data dir on purpose: os.tmpdir()
 * is a tmpfs on the production host, so a "temporary file" there is RAM again.
 */
const SPOOL_DIR = dataPath('tmp');
const SPOOL_PREFIX = 'webdav-put-';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// ─── Concurrency ───────────────────────────────────────────────────────────────
// The old upload queue was an unbounded array of closures, each holding the
// whole request body and a second, multipart copy of it: a Finder copy of a
// folder of videos held all of them in memory at once.
const putSlots = createLimiter(MAX_SPOOLED_PUTS);
const telegramWrites = createLimiter(1);

/** Runs a write that creates Telegram messages, one at a time, with a pause between them. */
function runTelegramWrite<T>(task: () => Promise<T>): Promise<T> {
  return telegramWrites.run(async () => {
    try {
      return await task();
    } finally {
      if (telegramWrites.waiting > 0) await sleep(UPLOAD_DELAY_MS);
    }
  });
}

// ─── Listings ──────────────────────────────────────────────────────────────────
/** A listing item from /api/files, reduced to what the bridge uses. */
interface DavItem {
  id: number;
  type: 'file' | 'folder';
  name?: string;
  filename?: string;
  size?: number;
  date?: number;
  mimeType?: string;
  isChunked?: boolean;
  chunkIds?: number[];
  groupId?: string;
}

interface FolderListing {
  items: DavItem[];
  /** The disk the folder was read from; writes into the folder go there. */
  groupId: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toDavItem(raw: unknown): DavItem | null {
  if (!isRecord(raw)) return null;
  const { id, type } = raw;
  if (typeof id !== 'number' || (type !== 'file' && type !== 'folder')) return null;
  const item: DavItem = { id, type };
  if (typeof raw['name'] === 'string') item.name = raw['name'];
  if (typeof raw['filename'] === 'string') item.filename = raw['filename'];
  if (typeof raw['size'] === 'number') item.size = raw['size'];
  if (typeof raw['date'] === 'number') item.date = raw['date'];
  if (typeof raw['mimeType'] === 'string') item.mimeType = raw['mimeType'];
  if (raw['isChunked'] === true) item.isChunked = true;
  const chunkIds = raw['chunkIds'];
  if (Array.isArray(chunkIds) && chunkIds.every((x): x is number => typeof x === 'number')) item.chunkIds = chunkIds;
  if (typeof raw['groupId'] === 'string' && raw['groupId'] !== '') item.groupId = raw['groupId'];
  return item;
}

function parseListing(data: unknown): FolderListing {
  if (!isRecord(data)) return { items: [], groupId: null };
  const rawItems = Array.isArray(data['items']) ? data['items'] : [];
  const items: DavItem[] = [];
  for (const raw of rawItems) {
    const item = toDavItem(raw);
    if (item !== null) items.push(item);
  }
  const groupId = typeof data['groupId'] === 'string' && data['groupId'] !== '' ? data['groupId'] : null;
  return { items, groupId };
}

interface CacheEntry { listing: FolderListing; time: number; }
const listingCache = new Map<string, CacheEntry>();
const CACHE_TTL = 30_000; // 30 seconds – match server-side Telegram message cache TTL

/**
 * The items of one folder. `fresh` skips the cache: a write that decides what
 * to replace must not decide it from a listing up to 30 s old.
 *
 * Null when the API could not be asked and nothing usable is cached — callers
 * answer 502 rather than pretend the folder is empty.
 */
async function fetchFolder(folderPath: string, fresh = false): Promise<FolderListing | null> {
  const now = Date.now();
  const cached = listingCache.get(folderPath);
  if (!fresh && cached !== undefined && now - cached.time < CACHE_TTL) return cached.listing;

  try {
    // `limit=0` is the whole folder. Without it /api/files answers its default
    // page of 100, and a bigger folder showed only its first hundred entries.
    const res = await fetch(`${API_BASE}/files?path=${encodeURIComponent(folderPath)}&limit=0`, {
      headers: apiHeaders(),
    });
    if (!res.ok) throw new Error(`API ${res.status}`);
    const listing = parseListing(await res.json());
    listingCache.set(folderPath, { listing, time: now });
    return listing;
  } catch (e) {
    console.error('[fetchFolder]', folderPath, e);
    if (fresh) return null;
    return cached !== undefined ? cached.listing : null;
  }
}

function invalidateFolder(folderPath: string): void {
  listingCache.delete(folderPath);
}

/** After a folder moved or went away, every cached listing below it is wrong too. */
function invalidateAllFolders(): void {
  listingCache.clear();
}

type Resolution =
  | { kind: 'root' }
  | { kind: 'found'; item: DavItem; listing: FolderListing }
  | { kind: 'missing' }
  | { kind: 'unavailable' };

async function resolvePath(target: DavPath): Promise<Resolution> {
  if (target.name === null) return { kind: 'root' };
  // macOS junk never exists here (see isJunkName).
  if (isJunkName(target.name)) return { kind: 'missing' };
  const listing = await fetchFolder(target.parentPath);
  if (listing === null) return { kind: 'unavailable' };
  const item = pickByName(listing.items, target.name, target.trailingSlash);
  return item === null ? { kind: 'missing' } : { kind: 'found', item, listing };
}

/** The message ids that make up an item: every chunk of a chunked file. */
function itemIds(item: DavItem): number[] {
  return item.isChunked === true && item.chunkIds !== undefined && item.chunkIds.length > 0 ? item.chunkIds : [item.id];
}

function itemDisk(item: DavItem, listing: FolderListing): string | null {
  return item.groupId ?? listing.groupId;
}

// ─── XML Helpers ───────────────────────────────────────────────────────────────
function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function toISO(epochSec?: number): string {
  if (epochSec === undefined || epochSec === 0) return new Date().toISOString();
  return new Date(epochSec * 1000).toISOString();
}

function toHTTPDate(epochSec?: number): string {
  if (epochSec === undefined || epochSec === 0) return new Date().toUTCString();
  return new Date(epochSec * 1000).toUTCString();
}

function buildPropfindEntry(href: string, displayName: string, isCollection: boolean, size: number, lastModified: number | undefined): string {
  const resourcetype = isCollection ? '<D:collection/>' : '';
  const contentLength = isCollection ? '' : `<D:getcontentlength>${size || 0}</D:getcontentlength>`;
  const lastMod = `<D:getlastmodified>${toHTTPDate(lastModified)}</D:getlastmodified>`;
  const creationDate = `<D:creationdate>${toISO(lastModified)}</D:creationdate>`;

  return `<D:response>
<D:href>${escapeXml(href)}</D:href>
<D:propstat>
<D:prop>
<D:resourcetype>${resourcetype}</D:resourcetype>
<D:displayname>${escapeXml(displayName)}</D:displayname>
${contentLength}
${lastMod}
${creationDate}
</D:prop>
<D:status>HTTP/1.1 200 OK</D:status>
</D:propstat>
</D:response>`;
}

function wrapMultistatus(entries: string[]): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
${entries.join('\n')}
</D:multistatus>`;
}

// ─── Responses ─────────────────────────────────────────────────────────────────
/**
 * Ends the response with a bare status, unless something already answered.
 * A PUT whose client went away mid-body, or a GET whose stream failed after
 * the headers, must not throw ERR_HTTP_HEADERS_SENT from the error path.
 */
function sendStatus(res: http.ServerResponse, status: number, body?: string): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  if (body !== undefined) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(body);
  } else {
    res.writeHead(status);
    res.end();
  }
}

function sendXml(res: http.ServerResponse, status: number, xml: string, extra?: Record<string, string>): void {
  const buf = Buffer.from(xml, 'utf-8');
  res.writeHead(status, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Content-Length': buf.length.toString(),
    ...extra,
  });
  res.end(buf);
}

// ─── API calls ─────────────────────────────────────────────────────────────────
async function postJson(endpoint: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${API_BASE}${endpoint}`, {
    method: 'POST',
    headers: apiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
}

/** Moves items to the trash, one request per disk. False if any request failed. */
async function deleteItems(items: DavItem[], fallbackGroupId: string | null, force = false): Promise<boolean> {
  const byDisk = new Map<string, number[]>();
  for (const item of items) {
    const groupId = item.groupId ?? fallbackGroupId;
    if (groupId === null) {
      console.error(`[WebDAV] Cannot delete item ${item.id}: its disk is unknown`);
      return false;
    }
    byDisk.set(groupId, [...(byDisk.get(groupId) ?? []), ...itemIds(item)]);
  }
  let ok = true;
  for (const [groupId, ids] of byDisk) {
    try {
      const res = await postJson('/delete', { ids, groupId, force });
      if (!res.ok) {
        ok = false;
        console.error(`[WebDAV] Delete API error: ${res.status} ${await res.text().catch(() => '')}`);
      }
    } catch (err) {
      ok = false;
      console.error('[WebDAV] Delete fetch error:', err);
    }
  }
  return ok;
}

/** Outcome of an upload: the stored item's id when the API returned it, or the status to answer with. */
type UploadOutcome = { ok: true; id: number | null } | { ok: false; status: number };

/** What a failed API answer becomes for the WebDAV client. */
function failureStatus(apiStatus: number | null): number {
  // 503 is "backup in progress, uploads disabled": temporary, and the client
  // may retry. 413/507 tell it the file cannot be stored at all.
  if (apiStatus === 503 || apiStatus === 413 || apiStatus === 507) return apiStatus;
  return 502;
}

/** A 4xx other than 408/429 will not change on retry. */
function isFinalStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

async function readUploadedId(res: Response): Promise<number | null> {
  const data: unknown = await res.json().catch(() => null);
  if (!isRecord(data) || !isRecord(data['item'])) return null;
  const id = data['item']['id'];
  return typeof id === 'number' ? id : null;
}

/** Small file: one multipart request, streamed from the spool file. */
async function uploadDirect(spoolPath: string, filename: string, folderPath: string, groupId: string | null): Promise<UploadOutcome> {
  const blob = await fs.openAsBlob(spoolPath, { type: getMimeType(filename) });
  let lastStatus: number | null = null;
  for (let attempt = 1; attempt <= WEBDAV_UPLOAD_RETRIES; attempt++) {
    try {
      const form = new FormData();
      form.append('path', folderPath);
      if (groupId !== null) form.append('groupId', groupId);
      // A file-backed Blob: undici streams it from disk while sending.
      form.append('file', blob as unknown as Blob, filename);
      const res = await fetch(`${API_BASE}/upload`, { method: 'POST', headers: apiHeaders(), body: form });
      if (res.ok) return { ok: true, id: await readUploadedId(res) };
      lastStatus = res.status;
      console.error(`[WebDAV] Upload API error (attempt ${attempt}): ${res.status} ${await res.text().catch(() => '')}`);
      if (isFinalStatus(res.status)) break;
    } catch (err) {
      console.error(`[WebDAV] Upload fetch error (attempt ${attempt}):`, err);
    }
    if (attempt < WEBDAV_UPLOAD_RETRIES) await sleep(1000 * attempt);
  }
  return { ok: false, status: failureStatus(lastStatus) };
}

/**
 * Large file: the browser's chunked protocol. Each chunk is its own POST to
 * /api/upload with `chunkMetadata`; /api/upload/finalize then records one
 * logical file. Chunks are slices of a file-backed Blob, so no chunk is ever
 * read into memory as a whole either.
 */
async function uploadChunked(spoolPath: string, size: number, filename: string, folderPath: string, groupId: string | null): Promise<UploadOutcome> {
  const chunkSize = getUploadChunkSize();
  const chunks = planChunks(size, chunkSize);
  const uploadId = randomUUID();
  const mimeType = getMimeType(filename);
  const blob = await fs.openAsBlob(spoolPath);
  // Identifies this version of the file to the session store. Each PUT is a
  // new upload with nothing to resume, so the upload id itself is enough.
  const fingerprint = `webdav-${uploadId}`;
  let lastStatus: number | null = null;

  for (const chunk of chunks) {
    let stored = false;
    for (let attempt = 1; attempt <= WEBDAV_UPLOAD_RETRIES && !stored; attempt++) {
      try {
        const form = new FormData();
        form.append('path', folderPath);
        if (groupId !== null) form.append('groupId', groupId);
        form.append('chunkMetadata', JSON.stringify({
          filename,
          path: folderPath,
          uploadId,
          chunkIndex: chunk.index,
          totalChunks: chunks.length,
          originalSize: size,
          mimeType,
          chunkSize,
          fingerprint,
        }));
        form.append('file', blob.slice(chunk.start, chunk.end) as unknown as Blob, `${filename}.part${chunk.index}`);
        const res = await fetch(`${API_BASE}/upload`, { method: 'POST', headers: apiHeaders(), body: form });
        if (res.ok) {
          stored = true;
          break;
        }
        lastStatus = res.status;
        console.error(`[WebDAV] Chunk ${chunk.index + 1}/${chunks.length} of "${filename}" failed (attempt ${attempt}): ${res.status} ${await res.text().catch(() => '')}`);
        if (isFinalStatus(res.status)) break;
      } catch (err) {
        console.error(`[WebDAV] Chunk ${chunk.index + 1}/${chunks.length} of "${filename}" fetch error (attempt ${attempt}):`, err);
      }
      if (attempt < WEBDAV_UPLOAD_RETRIES) await sleep(1000 * attempt);
    }
    if (!stored) {
      // Nothing was recorded as a file yet, so the chunks already sent are
      // only orphaned messages: ask the app to delete them.
      await postJson('/upload/cancel', { uploadId, ...(groupId !== null ? { groupId } : {}) }).catch(() => undefined);
      return { ok: false, status: failureStatus(lastStatus) };
    }
    console.log(`[WebDAV]   chunk ${chunk.index + 1}/${chunks.length} of "${filename}" stored`);
  }

  // Finalize is idempotent (an already finalized upload answers success), so
  // it is retried; it is never followed by a cancel, which could delete the
  // chunks of a file the app did record before its answer was lost.
  for (let attempt = 1; attempt <= FINALIZE_RETRIES; attempt++) {
    try {
      const res = await postJson('/upload/finalize', { uploadId, ...(groupId !== null ? { groupId } : {}) });
      if (res.ok) return { ok: true, id: await readUploadedId(res) };
      lastStatus = res.status;
      console.error(`[WebDAV] Finalize of "${filename}" failed (attempt ${attempt}): ${res.status} ${await res.text().catch(() => '')}`);
      if (isFinalStatus(res.status)) break;
    } catch (err) {
      console.error(`[WebDAV] Finalize of "${filename}" fetch error (attempt ${attempt}):`, err);
    }
    if (attempt < FINALIZE_RETRIES) await sleep(2000 * attempt);
  }
  return { ok: false, status: failureStatus(lastStatus) };
}

/**
 * Stores a spooled PUT body as `target`, replacing what was there.
 *
 * The folder is listed fresh first: it names the disk to write to and the
 * files this upload replaces. Those are deleted only after the new file is
 * stored, so a failed upload never costs the old copy — at worst a failed
 * delete leaves a duplicate, which WebDAV hides by showing the newest.
 */
async function storeUpload(target: DavPath, filename: string, spoolPath: string, size: number): Promise<{ ok: true; replaced: boolean } | { ok: false; status: number }> {
  const folderPath = target.parentPath;
  const listing = await fetchFolder(folderPath, true);
  if (listing === null) return { ok: false, status: 502 };
  const previous = findAllByName(listing.items, filename, 'file');

  console.log(`[WebDAV] Uploading "${filename}" (${size} bytes) → "${folderPath}"${previous.length > 0 ? ` replacing ${previous.length}` : ''}`);
  const outcome = size <= DIRECT_UPLOAD_MAX_BYTES
    ? await uploadDirect(spoolPath, filename, folderPath, listing.groupId)
    : await uploadChunked(spoolPath, size, filename, folderPath, listing.groupId);
  invalidateFolder(folderPath);
  if (!outcome.ok) return outcome;
  console.log(`[WebDAV] ✓ Uploaded "${filename}"`);

  const stale = previous.filter(item => item.id !== outcome.id);
  if (stale.length > 0) {
    const deleted = await deleteItems(stale, listing.groupId);
    if (deleted) console.log(`[WebDAV] ✓ Replaced ${stale.length} earlier "${filename}"`);
    else console.error(`[WebDAV] New "${filename}" stored, but the earlier copies could not be removed`);
    invalidateFolder(folderPath);
  }
  return { ok: true, replaced: previous.length > 0 };
}

/**
 * Streams a request body into a fresh file under SPOOL_DIR. The caller owns
 * the file and must delete it; on failure it is deleted here.
 */
async function spoolBody(req: http.IncomingMessage): Promise<{ spoolPath: string; size: number }> {
  await fs.promises.mkdir(SPOOL_DIR, { recursive: true });
  const spoolPath = path.join(SPOOL_DIR, `${SPOOL_PREFIX}${Date.now()}-${randomUUID()}.tmp`);
  try {
    await pipeline(req, fs.createWriteStream(spoolPath, { flags: 'wx' }));
    const { size } = await fs.promises.stat(spoolPath);
    return { spoolPath, size };
  } catch (err) {
    await fs.promises.rm(spoolPath, { force: true });
    throw err;
  }
}

/** Spool files a previous run left behind when it was killed mid-upload. */
function removeStaleSpoolFiles(): void {
  try {
    for (const entry of fs.readdirSync(SPOOL_DIR)) {
      if (entry.startsWith(SPOOL_PREFIX)) fs.rmSync(path.join(SPOOL_DIR, entry), { force: true });
    }
  } catch {
    // No spool dir yet: nothing to clean.
  }
}

// ─── HTTP Server ───────────────────────────────────────────────────────────────
const ALLOWED_METHODS = 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND, PROPPATCH, MOVE, COPY, LOCK, UNLOCK';

const server = http.createServer(async (req, res) => {
  const method = req.method?.toUpperCase() ?? 'GET';
  const rawUrl = req.url ?? '/';

  console.log(`[WebDAV] ${method} ${rawUrl}`);

  try {
    if (method === 'OPTIONS') {
      res.writeHead(200, {
        'DAV': '1, 2',
        'Allow': ALLOWED_METHODS,
        'Content-Length': '0',
        'MS-Author-Via': 'DAV',
      });
      res.end();
      return;
    }

    const target = parseDavPath(rawUrl);
    if (target === null) {
      req.resume();
      sendStatus(res, 400, 'Bad Request');
      return;
    }

    switch (method) {

      // ── PROPFIND ─────────────────────────────────────────────────────────
      case 'PROPFIND': {
        const depth = req.headers['depth'] ?? '1';
        const resolved = await resolvePath(target);
        if (resolved.kind === 'unavailable') { sendStatus(res, 502, 'Upstream error'); return; }
        if (resolved.kind === 'missing') { sendStatus(res, 404, 'Not Found'); return; }

        const isDir = resolved.kind === 'root' || resolved.item.type === 'folder';
        const entries: string[] = [];
        if (resolved.kind === 'root') {
          entries.push(buildPropfindEntry('/', '', true, 0, undefined));
        } else {
          entries.push(buildPropfindEntry(
            encodeHref(target.segments, isDir),
            itemName(resolved.item),
            isDir,
            resolved.item.size ?? 0,
            resolved.item.date,
          ));
        }

        if (isDir && depth !== '0') {
          const children = await fetchFolder(target.path);
          if (children === null) { sendStatus(res, 502, 'Upstream error'); return; }
          for (const child of visibleItems(children.items)) {
            const name = itemName(child);
            const isFolder = child.type === 'folder';
            entries.push(buildPropfindEntry(
              encodeHref([...target.segments, name], isFolder),
              name,
              isFolder,
              child.size ?? 0,
              child.date,
            ));
          }
        }

        sendXml(res, 207, wrapMultistatus(entries));
        break;
      }

      // ── GET / HEAD ───────────────────────────────────────────────────────
      case 'GET':
      case 'HEAD': {
        const resolved = await resolvePath(target);
        if (resolved.kind === 'unavailable') { sendStatus(res, 502, 'Upstream error'); return; }
        if (resolved.kind !== 'found' || resolved.item.type === 'folder') {
          sendStatus(res, 404, 'Not Found');
          return;
        }
        const { item, listing } = resolved;

        const headers: Record<string, string> = {
          'Content-Type': item.mimeType !== undefined && item.mimeType !== '' ? item.mimeType : 'application/octet-stream',
        };
        if (item.size !== undefined && item.size > 0) headers['Content-Length'] = item.size.toString();
        if (item.date !== undefined && item.date > 0) headers['Last-Modified'] = toHTTPDate(item.date);

        // HEAD is answered from the listing. It used to open the Telegram
        // stream as well and then abandon it unread.
        if (method === 'HEAD') {
          res.writeHead(200, headers);
          res.end();
          return;
        }

        // The listing names each item's disk; ids mean nothing without it.
        const groupId = itemDisk(item, listing);
        const diskParam = groupId !== null ? `&groupId=${encodeURIComponent(groupId)}` : '';
        // A chunked file by its id, as the browser asks for it: the app looks
        // the chunks up itself instead of taking hundreds of ids in the URL.
        const streamUrl = item.isChunked === true
          ? `${API_BASE}/stream?fileId=${item.id}${diskParam}`
          : `${API_BASE}/stream?id=${item.id}${diskParam}`;

        const upstream = await fetch(streamUrl, { headers: apiHeaders() });
        if (!upstream.ok || !upstream.body) {
          sendStatus(res, 502, 'Upstream error');
          return;
        }

        res.writeHead(200, headers);
        // pipeline() tears the upstream down when the client goes away, so
        // an abandoned download stops pulling from Telegram.
        await pipeline(Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream), res).catch((err: unknown) => {
          console.error(`[WebDAV] GET ${target.path} stream ended early:`, err instanceof Error ? err.message : err);
        });
        break;
      }

      // ── PUT (upload) ─────────────────────────────────────────────────────
      case 'PUT': {
        const filename = target.name;
        if (filename === null) {
          req.resume();
          sendStatus(res, 400, 'Bad Request');
          return;
        }

        // Ignore macOS junk writes
        if (isJunkName(filename)) {
          req.resume();
          sendStatus(res, 201);
          return;
        }

        // A slot is taken before the body is read: past MAX_SPOOLED_PUTS the
        // client waits on a full socket instead of filling the disk.
        if (putSlots.active >= MAX_SPOOLED_PUTS) {
          console.log(`[WebDAV] "${filename}" waits for an upload slot [${putSlots.waiting + 1} waiting]`);
        }
        await putSlots.run(async () => {
          let spool: { spoolPath: string; size: number };
          try {
            spool = await spoolBody(req);
          } catch (err) {
            console.error(`[WebDAV] PUT "${filename}" body not received:`, err instanceof Error ? err.message : err);
            sendStatus(res, 400, 'Incomplete body');
            return;
          }
          try {
            // Finder creates a 0-byte placeholder before the real PUT. It must
            // not replace an existing file, and the app rejects empty files.
            if (spool.size === 0) {
              sendStatus(res, 201);
              return;
            }
            const result = await runTelegramWrite(() => storeUpload(target, filename, spool.spoolPath, spool.size));
            if (result.ok) sendStatus(res, result.replaced ? 204 : 201);
            else sendStatus(res, result.status);
          } finally {
            await fs.promises.rm(spool.spoolPath, { force: true }).catch(() => undefined);
          }
        });
        break;
      }

      // ── MKCOL (create folder) ────────────────────────────────────────────
      case 'MKCOL': {
        req.resume();
        const folderName = target.name;
        if (folderName === null) {
          sendStatus(res, 405);
          return;
        }

        console.log(`[WebDAV] Queuing MKCOL "${folderName}" in "${target.parentPath}"`);

        const status = await runTelegramWrite(async () => {
          const listing = await fetchFolder(target.parentPath, true);
          if (listing === null) return 502;
          // An existing collection is 405 (RFC 4918 §9.3.1). The app would
          // otherwise create a second folder of the same name.
          if (findAllByName(listing.items, folderName, 'folder').length > 0) return 405;

          // `path`, not `parentPath`: the route never read the latter, so
          // every folder made through WebDAV landed in the root.
          const mkRes = await postJson('/create-folder', {
            name: folderName,
            path: target.parentPath,
            ...(listing.groupId !== null ? { groupId: listing.groupId } : {}),
          });
          invalidateFolder(target.parentPath);
          // The listing above can be a moment old: a folder made in between is
          // refused by the app with 409, which is still "it already exists".
          if (mkRes.status === 409) return 405;
          if (!mkRes.ok) {
            console.error(`[WebDAV] Create folder API error: ${mkRes.status} ${await mkRes.text().catch(() => '')}`);
            return 502;
          }
          console.log(`[WebDAV] ✓ Created folder "${folderName}"`);
          return 201;
        });

        sendStatus(res, status);
        break;
      }

      // ── DELETE ───────────────────────────────────────────────────────────
      case 'DELETE': {
        req.resume();
        const resolved = await resolvePath(target);
        if (resolved.kind === 'unavailable') { sendStatus(res, 502); return; }
        if (resolved.kind === 'root') { sendStatus(res, 403); return; }
        if (resolved.kind === 'missing') { sendStatus(res, 404); return; }
        const { item, listing } = resolved;

        // A collection goes with everything in it (RFC 4918 §9.6.1): `force`,
        // or the app answers folder_not_empty and Finder reports an error.
        // Like every delete here it is a move to the app's trash.
        const isFolder = item.type === 'folder';
        const ok = await deleteItems([item], listing.groupId, isFolder);
        invalidateFolder(target.parentPath);
        if (isFolder) invalidateAllFolders();

        sendStatus(res, ok ? 204 : 502);
        break;
      }

      // ── MOVE ─────────────────────────────────────────────────────────────
      case 'MOVE': {
        req.resume();
        const resolved = await resolvePath(target);
        if (resolved.kind === 'unavailable') { sendStatus(res, 502); return; }
        if (resolved.kind === 'root') { sendStatus(res, 403); return; }
        if (resolved.kind === 'missing') { sendStatus(res, 404); return; }
        const { item, listing } = resolved;

        const destinationHeader = req.headers['destination'];
        const destination = typeof destinationHeader === 'string' ? parseDavPath(destinationHeader) : null;
        if (destination?.name == null) {
          sendStatus(res, 400);
          return;
        }
        if (destination.path === target.path) {
          sendStatus(res, 403);
          return;
        }

        const groupId = itemDisk(item, listing);
        if (groupId === null) {
          console.error(`[WebDAV] MOVE ${target.path}: the item's disk is unknown`);
          sendStatus(res, 502);
          return;
        }

        // What already carries the new name. Overwrite: F forbids replacing it
        // (RFC 4918 §10.6); otherwise files of that name are replaced, after
        // the move succeeded, like a PUT. A folder over a folder is refused
        // rather than silently deleting a whole tree.
        const destListing = await fetchFolder(destination.parentPath, true);
        if (destListing === null) { sendStatus(res, 502); return; }
        const occupying = findAllByName(destListing.items, destination.name, item.type)
          .filter(existing => existing.id !== item.id);
        const overwrite = String(req.headers['overwrite'] ?? 'T').toUpperCase() !== 'F';
        if (occupying.length > 0 && (!overwrite || item.type === 'folder')) {
          sendStatus(res, 412);
          return;
        }

        const mvRes = await postJson('/move', {
          ids: itemIds(item),
          filename: destination.name,
          newPath: destination.parentPath,
          groupId,
        });
        invalidateFolder(target.parentPath);
        invalidateFolder(destination.parentPath);
        if (item.type === 'folder') invalidateAllFolders();
        if (!mvRes.ok) {
          console.error(`[WebDAV] Move API error: ${mvRes.status} ${await mvRes.text().catch(() => '')}`);
          sendStatus(res, 502);
          return;
        }

        if (occupying.length > 0) {
          const replaced = await deleteItems(occupying, destListing.groupId);
          if (!replaced) console.error(`[WebDAV] Moved to "${destination.path}", but the file it replaced could not be removed`);
          invalidateFolder(destination.parentPath);
        }
        sendStatus(res, occupying.length > 0 ? 204 : 201);
        break;
      }

      // ── PROPPATCH (stub – Finder sends these) ───────────────────────────
      case 'PROPPATCH': {
        req.resume();
        sendXml(res, 207, wrapMultistatus([
          `<D:response><D:href>${escapeXml(encodeHref(target.segments, target.trailingSlash))}</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`,
        ]));
        break;
      }

      // ── LOCK (stub – Finder sends these for file writes) ────────────────
      case 'LOCK': {
        req.resume();
        const lockToken = `opaquelocktoken:${randomUUID()}`;
        const xml = `<?xml version="1.0" encoding="utf-8"?>
<D:prop xmlns:D="DAV:">
<D:lockdiscovery>
<D:activelock>
<D:locktype><D:write/></D:locktype>
<D:lockscope><D:exclusive/></D:lockscope>
<D:depth>0</D:depth>
<D:timeout>Second-600</D:timeout>
<D:locktoken><D:href>${lockToken}</D:href></D:locktoken>
</D:activelock>
</D:lockdiscovery>
</D:prop>`;
        sendXml(res, 200, xml, { 'Lock-Token': `<${lockToken}>` });
        break;
      }

      // ── UNLOCK ───────────────────────────────────────────────────────────
      case 'UNLOCK': {
        req.resume();
        sendStatus(res, 204);
        break;
      }

      // ── Fallback ─────────────────────────────────────────────────────────
      default: {
        req.resume();
        console.log(`[WebDAV] Unhandled method: ${method}`);
        res.writeHead(405, { 'Allow': 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND, PROPPATCH, MOVE, LOCK, UNLOCK' });
        res.end();
      }
    }
  } catch (err) {
    console.error(`[WebDAV] Error handling ${method} ${rawUrl}:`, err);
    sendStatus(res, 500, 'Internal Server Error');
  }
});

// Node closes a request whose body has not fully arrived within 5 minutes by
// default. A large PUT over a slow link takes longer than that, and so can one
// waiting for an upload slot before its body is read. The server only listens
// on 127.0.0.1, so there is no slow-client attack to defend against here.
server.requestTimeout = 0;

process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));
process.on('unhandledRejection', (reason) => console.error('[unhandledRejection]', reason));

removeStaleSpoolFiles();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`WebDAV Server running on http://127.0.0.1:${PORT}`);
  console.log(`  → proxying to ${API_BASE}`);
  console.log(`  → spooling uploads in ${SPOOL_DIR}`);

  // Auto-mount on macOS
  if (os.platform() === 'darwin') {
    setTimeout(() => {
      console.log('Attempting to mount volume in Finder...');
      exec(`mount_webdav -s -S -v UnlimiDrive http://localhost:${PORT}/ /Volumes/UnlimiDrive 2>&1 || osascript -e 'mount volume "http://localhost:${PORT}"'`, (error, stdout, stderr) => {
        if (error) {
          console.log('Auto-mount did not succeed. Try manually:');
          console.log(`  Finder → Go → Connect to Server → http://localhost:${PORT}`);
          if (stderr) console.log('  stderr:', stderr);
          if (stdout) console.log('  stdout:', stdout);
        } else {
          console.log('Successfully mounted UnlimiDrive in Finder!');
        }
      });
    }, 1500);
  }
});
