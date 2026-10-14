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
 */

import http from 'http';
import { exec } from 'child_process';
import os from 'os';
import { Readable } from 'stream';
import {
  API_BASE,
  WEBDAV_PORT as PORT,
  WEBDAV_SECRET,
  WEBDAV_SECRET_HEADER,
} from '../lib/webdav/config';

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

const UPLOAD_DELAY_MS = 500;  // delay between sequential uploads
const WEBDAV_UPLOAD_RETRIES = 2;

// ─── Upload Queue (serializes concurrent PUTs to avoid overwhelming Telegram) ──
interface QueuedUpload {
  execute: () => Promise<boolean>;
  resolve: (ok: boolean) => void;
}
const uploadQueue: QueuedUpload[] = [];
let isProcessingQueue = false;

async function enqueueUpload(execute: () => Promise<boolean>): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    uploadQueue.push({ execute, resolve });
    processQueue();
  });
}

async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;

  while (uploadQueue.length > 0) {
    const job = uploadQueue.shift()!;
    try {
      const result = await job.execute();
      job.resolve(result);
    } catch (err) {
      console.error('[WebDAV] Queue job error:', err);
      job.resolve(false);
    }
    // Breathing room between uploads
    if (uploadQueue.length > 0) {
      await new Promise(r => setTimeout(r, UPLOAD_DELAY_MS));
    }
  }

  isProcessingQueue = false;
}

// ─── Caching ───────────────────────────────────────────────────────────────────
interface CacheEntry { items: any[]; time: number; }
const itemsCache = new Map<string, CacheEntry>();
const CACHE_TTL = 30_000; // 30 seconds – match server-side Telegram message cache TTL

async function fetchItems(targetPath: string): Promise<any[]> {
  const now = Date.now();
  const cached = itemsCache.get(targetPath);
  if (cached && now - cached.time < CACHE_TTL) return cached.items;

  try {
    const res = await fetch(`${API_BASE}/files?path=${encodeURIComponent(targetPath)}`, {
      headers: apiHeaders(),
    });
    if (!res.ok) throw new Error(`API ${res.status}`);
    const data = await res.json();
    const items = data.items || [];
    itemsCache.set(targetPath, { items, time: now });
    return items;
  } catch (e) {
    console.error('[fetchItems]', e);
    return cached ? cached.items : [];
  }
}

function getItemName(item: any): string {
  return item.type === 'folder' ? item.name : item.filename;
}

async function resolveItem(reqPath: string): Promise<any | null> {
  if (reqPath === '/' || reqPath === '') return { type: 'folder', path: '/', name: 'root', _isRoot: true };

  const segments = reqPath.replace(/^\//, '').split('/');
  const itemName = segments[segments.length - 1];
  if (!itemName) return null;
  const parentPath = segments.length > 1 ? '/' + segments.slice(0, -1).join('/') : '/';

  // Ignore macOS junk
  if (itemName === '.DS_Store' || itemName.startsWith('._') || itemName === '.Trash' || itemName === '.Trashes' || itemName === '.ql_disablethumbnails' || itemName === '.ql_disablecache' || itemName === '.hidden' || itemName === '.Spotlight-V100' || itemName === '.fseventsd' || itemName === 'Icon\r') {
    return null;
  }

  const items = await fetchItems(parentPath);
  for (const item of items) {
    const name = getItemName(item);
    if (name === decodeURIComponent(itemName)) return item;
  }
  return null;
}

// ─── XML Helpers ───────────────────────────────────────────────────────────────
function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function toISO(epochSec?: number): string {
  if (!epochSec) return new Date().toISOString();
  return new Date(epochSec * 1000).toISOString();
}

function toHTTPDate(epochSec?: number): string {
  if (!epochSec) return new Date().toUTCString();
  return new Date(epochSec * 1000).toUTCString();
}

function buildPropfindEntry(href: string, isCollection: boolean, size: number, lastModified: number | undefined): string {
  const displayName = decodeURIComponent(href.split('/').filter(Boolean).pop() || '');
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

// ─── Request body reader ───────────────────────────────────────────────────────
function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ─── Multipart builder (bypasses unreliable Node.js FormData/Blob) ─────────────
function buildMultipart(fields: Record<string, string>, fileFieldName: string, fileBuffer: Buffer, filename: string): { body: Buffer; contentType: string } {
  const boundary = '----WebDAVUpload' + crypto.randomUUID().replace(/-/g, '');
  const parts: Buffer[] = [];

  for (const [key, value] of Object.entries(fields)) {
    parts.push(Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${key}"\r\n\r\n` +
      `${value}\r\n`
    ));
  }

  parts.push(Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fileFieldName}"; filename="${filename}"\r\n` +
    `Content-Type: application/octet-stream\r\n\r\n`
  ));
  parts.push(fileBuffer);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));

  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

// ─── HTTP Server ───────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const method = req.method?.toUpperCase() || 'GET';
  const url = decodeURIComponent(req.url || '/');
  const reqPath = url.endsWith('/') && url !== '/' ? url.slice(0, -1) : url;

  console.log(`[WebDAV] ${method} ${url}`);

  try {
    switch (method) {

      // ── OPTIONS ──────────────────────────────────────────────────────────
      case 'OPTIONS': {
        res.writeHead(200, {
          'DAV': '1, 2',
          'Allow': 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND, PROPPATCH, MOVE, COPY, LOCK, UNLOCK',
          'Content-Length': '0',
          'MS-Author-Via': 'DAV',
        });
        res.end();
        break;
      }

      // ── PROPFIND ─────────────────────────────────────────────────────────
      case 'PROPFIND': {
        const depth = req.headers['depth'] || '1';
        const item = await resolveItem(reqPath);

        if (!item) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
          return;
        }

        const entries: string[] = [];
        const isDir = item.type === 'folder';
        const selfHref = reqPath === '/' ? '/' : reqPath + (isDir ? '/' : '');
        entries.push(buildPropfindEntry(selfHref, isDir, item.size || 0, item.date));

        if (isDir && depth !== '0') {
          // List children
          const childPath = item._isRoot ? '/' : reqPath;
          const children = await fetchItems(childPath);
          for (const child of children) {
            const name = getItemName(child);
            if (!name) continue;
            const childHref = (reqPath === '/' ? '/' : reqPath + '/') + encodeURIComponent(name) + (child.type === 'folder' ? '/' : '');
            entries.push(buildPropfindEntry(childHref, child.type === 'folder', child.size || 0, child.date));
          }
        }

        const xml = wrapMultistatus(entries);
        const buf = Buffer.from(xml, 'utf-8');
        res.writeHead(207, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Length': buf.length.toString(),
        });
        res.end(buf);
        break;
      }

      // ── GET / HEAD ───────────────────────────────────────────────────────
      case 'GET':
      case 'HEAD': {
        const item = await resolveItem(reqPath);
        if (!item || item.type === 'folder') {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
          return;
        }

        // The listing names each item's disk; ids mean nothing without it.
        const diskParam = item.groupId ? `&groupId=${encodeURIComponent(item.groupId)}` : '';
        const streamUrl = item.isChunked
          ? `${API_BASE}/stream?ids=${item.chunkIds.join(',')}${diskParam}`
          : `${API_BASE}/stream?id=${item.id}${diskParam}`;

        const upstream = await fetch(streamUrl, { headers: apiHeaders() });
        if (!upstream.ok || !upstream.body) {
          res.writeHead(502);
          res.end('Upstream error');
          return;
        }

        const headers: Record<string, string> = {
          'Content-Type': item.mimeType || 'application/octet-stream',
        };
        if (item.size) headers['Content-Length'] = item.size.toString();
        if (item.date) headers['Last-Modified'] = toHTTPDate(item.date);

        if (method === 'HEAD') {
          res.writeHead(200, headers);
          res.end();
        } else {
          res.writeHead(200, headers);
          const readable = Readable.fromWeb(upstream.body as any);
          readable.pipe(res);
        }
        break;
      }

      // ── PUT (upload) ─────────────────────────────────────────────────────
      case 'PUT': {
        const body = await readBody(req);
        const segments = reqPath.replace(/^\//, '').split('/');
        const filename = segments[segments.length - 1];
        if (!filename) {
          res.writeHead(400);
          res.end('Bad Request');
          return;
        }
        const parentPath = segments.length > 1 ? '/' + segments.slice(0, -1).join('/') : '/';

        // Ignore macOS junk writes
        if (filename === '.DS_Store' || filename.startsWith('._')) {
          res.writeHead(201);
          res.end();
          return;
        }

        // Skip empty PUTs (Finder sometimes creates 0-byte placeholders)
        if (body.length === 0) {
          res.writeHead(201);
          res.end();
          return;
        }

        const queueDepth = uploadQueue.length;
        console.log(`[WebDAV] Queuing "${filename}" (${body.length} bytes) → "${parentPath}" [queue: ${queueDepth} pending]`);

        const ok = await enqueueUpload(async () => {
          const { body: multipartBody, contentType } = buildMultipart(
            { path: parentPath },
            'file',
            body,
            filename
          );

          // Retry at the WebDAV layer too
          for (let attempt = 1; attempt <= WEBDAV_UPLOAD_RETRIES; attempt++) {
            try {
              const upRes = await fetch(`${API_BASE}/upload`, {
                method: 'POST',
                headers: apiHeaders({ 'Content-Type': contentType }),
                body: multipartBody as any,
              });

              if (upRes.ok) {
                itemsCache.delete(parentPath);
                console.log(`[WebDAV] ✓ Uploaded "${filename}"`);
                return true;
              }

              const errText = await upRes.text();
              console.error(`[WebDAV] Upload API error (attempt ${attempt}): ${upRes.status} ${errText}`);
            } catch (err: any) {
              console.error(`[WebDAV] Upload fetch error (attempt ${attempt}): ${err.message}`);
            }

            if (attempt < WEBDAV_UPLOAD_RETRIES) {
              await new Promise(r => setTimeout(r, 1000 * attempt));
            }
          }
          return false;
        });

        res.writeHead(ok ? 201 : 500);
        res.end();
        break;
      }

      // ── MKCOL (create folder) ────────────────────────────────────────────
      case 'MKCOL': {
        const segments = reqPath.replace(/^\//, '').split('/');
        const folderName = segments[segments.length - 1];
        const parentPath = segments.length > 1 ? '/' + segments.slice(0, -1).join('/') : '/';

        console.log(`[WebDAV] Queuing MKCOL "${folderName}" in "${parentPath}"`);

        const ok = await enqueueUpload(async () => {
          const mkRes = await fetch(`${API_BASE}/create-folder`, {
            method: 'POST',
            headers: apiHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ name: folderName, parentPath }),
          });

          itemsCache.delete(parentPath);
          if (mkRes.ok) {
            console.log(`[WebDAV] ✓ Created folder "${folderName}"`);
          }
          return mkRes.ok;
        });

        res.writeHead(ok ? 201 : 500);
        res.end();
        break;
      }

      // ── DELETE ───────────────────────────────────────────────────────────
      case 'DELETE': {
        const item = await resolveItem(reqPath);
        if (!item || item._isRoot) {
          res.writeHead(404);
          res.end();
          return;
        }

        const idsToDelete = item.isChunked ? item.chunkIds : [item.id];
        const delRes = await fetch(`${API_BASE}/delete`, {
          method: 'POST',
          headers: apiHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ids: idsToDelete, groupId: item.groupId }),
        });

        // Invalidate parent cache
        const segments = reqPath.replace(/^\//, '').split('/');
        const parentPath = segments.length > 1 ? '/' + segments.slice(0, -1).join('/') : '/';
        itemsCache.delete(parentPath);

        res.writeHead(delRes.ok ? 204 : 500);
        res.end();
        break;
      }

      // ── MOVE ─────────────────────────────────────────────────────────────
      case 'MOVE': {
        const item = await resolveItem(reqPath);
        if (!item || item._isRoot) {
          res.writeHead(404);
          res.end();
          return;
        }

        const destination = req.headers['destination'] as string;
        if (!destination) {
          res.writeHead(400);
          res.end();
          return;
        }

        // Parse destination path from full URL
        let destPath: string;
        try {
          const destUrl = new URL(destination);
          destPath = decodeURIComponent(destUrl.pathname);
        } catch {
          destPath = decodeURIComponent(destination);
        }
        if (destPath.endsWith('/')) destPath = destPath.slice(0, -1);

        const destSegments = destPath.replace(/^\//, '').split('/');
        const newFilename = destSegments[destSegments.length - 1];
        const newParentPath = destSegments.length > 1 ? '/' + destSegments.slice(0, -1).join('/') : '/';

        const idsToMove = item.isChunked ? item.chunkIds : [item.id];
        const mvRes = await fetch(`${API_BASE}/move`, {
          method: 'POST',
          headers: apiHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ids: idsToMove, filename: newFilename, newPath: newParentPath, groupId: item.groupId }),
        });

        // Invalidate caches
        const srcSegments = reqPath.replace(/^\//, '').split('/');
        const srcParent = srcSegments.length > 1 ? '/' + srcSegments.slice(0, -1).join('/') : '/';
        itemsCache.delete(srcParent);
        itemsCache.delete(newParentPath);

        res.writeHead(mvRes.ok ? 201 : 500);
        res.end();
        break;
      }

      // ── PROPPATCH (stub – Finder sends these) ───────────────────────────
      case 'PROPPATCH': {
        const xml = wrapMultistatus([
          `<D:response><D:href>${escapeXml(reqPath)}</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
        ]);
        const buf = Buffer.from(xml, 'utf-8');
        res.writeHead(207, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Length': buf.length.toString(),
        });
        res.end(buf);
        break;
      }

      // ── LOCK (stub – Finder sends these for file writes) ────────────────
      case 'LOCK': {
        const lockToken = `opaquelocktoken:${crypto.randomUUID()}`;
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
        const buf = Buffer.from(xml, 'utf-8');
        res.writeHead(200, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Length': buf.length.toString(),
          'Lock-Token': `<${lockToken}>`,
        });
        res.end(buf);
        break;
      }

      // ── UNLOCK ───────────────────────────────────────────────────────────
      case 'UNLOCK': {
        res.writeHead(204);
        res.end();
        break;
      }

      // ── Fallback ─────────────────────────────────────────────────────────
      default: {
        console.log(`[WebDAV] Unhandled method: ${method}`);
        res.writeHead(405, { 'Allow': 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND, PROPPATCH, MOVE, LOCK, UNLOCK' });
        res.end();
      }
    }
  } catch (err) {
    console.error(`[WebDAV] Error handling ${method} ${url}:`, err);
    res.writeHead(500);
    res.end('Internal Server Error');
  }
});

process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));

server.listen(PORT, '127.0.0.1', () => {
  console.log(`WebDAV Server running on http://127.0.0.1:${PORT}`);
  console.log(`  → proxying to ${API_BASE}`);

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
