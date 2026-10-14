import { NextRequest } from "next/server";
import bigInt from "big-integer";
import { getTelegramClient } from "@/lib/telegram/client";
import { resolveGroupId } from "@/lib/groups/storage";
import { createLogger } from "@/lib/logger";
import { hasLocalConfiguredTelegramSession, verifyAppSessionCookie } from "@/lib/auth/session";
import { loadDiskIndex } from "@/lib/diskIndex/storage";
import { getItemById } from "@/lib/diskIndex/db";
import type { DiskIndexItem } from "@/lib/diskIndex/types";
import { validateShareToken } from "@/lib/shareTokens/storage";
import type { ShareToken } from "@/lib/shareTokens/storage";
import { findLatestCompletedSessionChunkIds } from "@/lib/upload/chunkSessions";
import { hasWebDAVSecret } from "@/lib/webdav/config";
import { isSafeInlineType, untrustedContentHeaders } from "@/lib/http/untrustedContent";

export const dynamic = 'force-dynamic';

const logger = createLogger('StreamAPI');
const DOWNLOAD_REQUEST_SIZE = 1024 * 1024;

function getCorsHeaders(req: NextRequest): Record<string, string> {
  const origin = req.headers.get('origin');
  const requestOrigin = new URL(req.url).origin;
  let allowedOrigin = requestOrigin;

  if (origin) {
    try {
      const originUrl = new URL(origin);
      const requestUrl = new URL(req.url);
      const isSameOrigin = originUrl.origin === requestUrl.origin;
      const isLocalOrigin = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(originUrl.hostname);
      allowedOrigin = isSameOrigin || isLocalOrigin ? origin : requestOrigin;
    } catch {
      allowedOrigin = requestOrigin;
    }
  }

  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Vary': 'Origin',
  };
}

interface ParsedRange {
  start: number;
  end: number;
}

interface MessageSegment {
  message: any;
  start: number;
  end: number;
  size: number;
}

function getRequestedIds(id: string | null, idsParam: string | null): number[] {
  if (idsParam) {
    return idsParam.split(',').map(Number).filter(Number.isInteger);
  }

  if (!id) {
    return [];
  }

  const parsed = Number(id);
  return Number.isInteger(parsed) ? [parsed] : [];
}

function getSharedFile(items: DiskIndexItem[], targetIds: number[]) {
  return items.find((item): item is Extract<DiskIndexItem, { type: 'file' }> => {
    if (item.type !== 'file') return false;
    return fileMatchesTargetIds(item, targetIds);
  });
}

function fileMatchesTargetIds(item: Extract<DiskIndexItem, { type: 'file' }>, targetIds: number[]) {
  if (item.isChunked && item.chunkIds?.length) {
    if (targetIds.length === 1 && targetIds[0] === item.id) return true;
    return item.chunkIds.length === targetIds.length && item.chunkIds.every((chunkId, index) => chunkId === targetIds[index]);
  }
  return targetIds.length === 1 && item.id === targetIds[0];
}

async function shareTokenAllowsTargets(shareToken: ShareToken, targetIds: number[]): Promise<boolean> {
  if (shareToken.targetType === 'file') {
    if (typeof shareToken.fileId !== 'number') return false;
    const item = await getItemById(shareToken.groupId, shareToken.fileId);
    return Boolean(item && item.type === 'file' && fileMatchesTargetIds(item, targetIds));
  }

  const index = await loadDiskIndex(shareToken.groupId);
  const items = index.items[shareToken.folderPath] ?? [];
  return Boolean(getSharedFile(items, targetIds));
}

function getMessageSize(message: any): number {
  return Number(message?.media?.document?.size ?? 0);
}

function getTotalSize(orderedMessages: any[]): number {
  const firstMessage = orderedMessages[0];
  if (!firstMessage) {
    return 0;
  }

  try {
    if (firstMessage.message) {
      const parsed = JSON.parse(firstMessage.message);
      if (parsed.originalSize) {
        return Number(parsed.originalSize);
      }
    }
  } catch {}

  return orderedMessages.reduce((sum, message) => sum + getMessageSize(message), 0);
}

function parseRangeHeader(rangeHeader: string | null, totalSize: number): ParsedRange | null {
  if (!rangeHeader || totalSize <= 0) {
    return null;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return null;
  }

  const [, startRaw, endRaw] = match;
  let start: number;
  let end: number;

  if (startRaw === '' && endRaw === '') {
    return null;
  }

  if (startRaw === '') {
    const suffixLength = Number(endRaw);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return null;
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number(startRaw);
    if (!Number.isFinite(start) || start < 0) {
      return null;
    }

    if (endRaw === '') {
      end = totalSize - 1;
    } else {
      end = Number(endRaw);
      if (!Number.isFinite(end)) {
        return null;
      }
    }
  }

  if (start >= totalSize || end < start) {
    return { start: totalSize, end: totalSize - 1 };
  }

  return {
    start,
    end: Math.min(end, totalSize - 1),
  };
}

function buildMessageSegments(messages: any[]): MessageSegment[] {
  let cursor = 0;

  return messages
    .map((message) => {
      const size = getMessageSize(message);
      const segment: MessageSegment = {
        message,
        start: cursor,
        end: cursor + size - 1,
        size,
      };
      cursor += size;
      return segment;
    })
    .filter(segment => segment.size > 0);
}

/**
 * Access that does not depend on the disk or the file asked for: a signed-in
 * session, the local admin bypass, or the WebDAV secret. A share token is the
 * other way in, and it is judged against a specific disk and file, so it is
 * not this.
 */
async function hasCallerAccess(req: NextRequest): Promise<boolean> {
  if (hasLocalConfiguredTelegramSession(req.url) || hasWebDAVSecret(req.headers)) return true;
  return verifyAppSessionCookie(req.cookies.get('ud_session')?.value);
}

async function authorizeStreamAccess(req: NextRequest, groupId: string, targetIds: number[]): Promise<boolean> {
  if (await hasCallerAccess(req)) {
    return true;
  }

  const token = new URL(req.url).searchParams.get('token');
  if (!token) {
    return false;
  }

  const shareToken = validateShareToken(token);
  if (!shareToken || shareToken.groupId !== groupId) {
    return false;
  }

  return shareTokenAllowsTargets(shareToken, targetIds);
}

export async function OPTIONS(req: NextRequest) {
  return new Response(null, {
    status: 200,
    headers: getCorsHeaders(req),
  });
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const idsParam = searchParams.get('ids');
    const fileIdParam = searchParams.get('fileId');
    const isDownload = searchParams.get('download') === 'true';
    const filename = searchParams.get('filename') || 'file';
    const groupIdParam = searchParams.get('groupId');

    if (![id, idsParam, fileIdParam].some(value => value !== null && value !== '')) {
      return new Response('Missing params', { status: 400 });
    }

    // The disk has to be known before a share token can be checked against it,
    // so it is resolved ahead of authorization — and that is why it must not
    // throw. `getActiveGroupId()` did, when no disk was active, and every request
    // without `groupId`, signed in or not, got a 500 out of it. A disk that
    // cannot be resolved is still answered by who is asking: a stranger gets the
    // same 401 as on a disk that exists, so the answer does not tell them which
    // disk ids this server has.
    const groupId = resolveGroupId(groupIdParam);
    if (groupId === null) {
      if (!await hasCallerAccess(req)) return new Response('Not authenticated', { status: 401 });
      return (groupIdParam ?? '').trim() !== ''
        ? new Response('Not found', { status: 404 })
        : new Response('Missing params', { status: 400 });
    }

    // fileId mode: resolve chunk IDs from disk index (scales to 500+ chunks)
    let targetIds: number[];
    let item: DiskIndexItem | null = null;

    if (fileIdParam) {
      const fileId = Number(fileIdParam);
      if (!Number.isInteger(fileId)) return new Response('Invalid params', { status: 400 });
      if (!await authorizeStreamAccess(req, groupId, [fileId])) {
        return new Response('Not authenticated', { status: 401 });
      }
      item = await getItemById(groupId, fileId);
      if (!item || item.type !== 'file') return new Response('Not found', { status: 404 });
      if (item.isChunked) {
        // The index's own chunk list first. The session lookup is keyed on
        // filename, path and size — not on the disk, which `chunk_sessions` does not
        // record — so preferring it served the source disk's message ids against a
        // backup copy, or the parts of a different file with the same name and size.
        // It stays only as the fallback for a row that lost its chunk list.
        targetIds = item.chunkIds?.length
          ? item.chunkIds
          : (findLatestCompletedSessionChunkIds(item.filename || '', item.path, item.size || 0) ?? [item.id]);
      } else {
        targetIds = [item.id];
      }
    } else {
      targetIds = getRequestedIds(id, idsParam);
      if (targetIds.length === 0) return new Response('Invalid params', { status: 400 });
      if (!await authorizeStreamAccess(req, groupId, targetIds)) {
        return new Response('Not authenticated', { status: 401 });
      }
      const targetId = targetIds[0];
      if (targetId === undefined) return new Response('Invalid params', { status: 400 });
      const { getFileByAnyId } = await import("@/lib/diskIndex/db");
      item = await getFileByAnyId(groupId, targetId);
      if (!item || item.type !== 'file') return new Response('Not found', { status: 404 });
      // The ACL below is decided on this one item, while every id in the list is
      // fetched and streamed. Unless the list is exactly this file's own message
      // or chunks, `ids=<mine>,<theirs>` with a Range past the first file read
      // out somebody else's.
      if (!fileMatchesTargetIds(item, targetIds)) return new Response('Not found', { status: 404 });
    }

    // Now verify that this caller may have this particular file.
    //
    // This used to re-implement the path ACL inline, which stopped being safe
    // once files could have owners: a plain user with a blank `allowed_paths`
    // passes `isPathAllowed` on everything, so the inline version would have
    // streamed another user's personal file to them on a guessed id. The shared
    // check knows about ownership, so it is used here instead of a copy.
    //
    // A null profile means the request carried no session at all and got here on
    // a share token, which `authorizeStreamAccess` already validated against
    // these exact targets — there is no user whose ACL could apply.
    //
    // The disk is checked here too: `groupId` comes off the query, and a signed
    // in caller is judged by their own grants — a disk the admin never gave them
    // is not readable just because they guessed an id on it.
    const { getAccessProfile, canAccessItem, canUseGroup } = await import("@/lib/auth/access");
    const profile = await getAccessProfile(req);
    if (profile && (!canUseGroup(profile, groupId) || !canAccessItem(profile, item))) {
      // 404, not 403: a refusal that confirms the id exists is how someone maps
      // out what another user holds.
      return new Response('Not found', { status: 404 });
    }

    const client = await getTelegramClient();

    // gramjs getMessages silently drops IDs not in its local cache when called
    // with a large batch. Fetch in chunks of 100 (Telegram API hard limit) to
    // ensure every message is retrieved via a real network request.
    const BATCH_SIZE = 100;
    const allMessages: any[] = [];
    for (let i = 0; i < targetIds.length; i += BATCH_SIZE) {
      const batchIds = targetIds.slice(i, i + BATCH_SIZE);
      const batchMessages = await client.getMessages(groupId, { ids: batchIds });
      const fetched = batchMessages.filter(Boolean);
      logger.info('getMessages batch', {
        batchIndex: Math.floor(i / BATCH_SIZE),
        requested: batchIds.length,
        received: fetched.length,
        missingIds: batchIds.filter(id => !fetched.find((m: any) => m.id === id)),
      });
      allMessages.push(...fetched);
    }
    const messages = allMessages;
    logger.info('getMessages total', { requested: targetIds.length, received: messages.length });

    const messageMap = new Map();
    messages.forEach(message => {
      if (message) {
        messageMap.set(message.id, message);
      }
    });
    const orderedMessages = targetIds.map(targetId => messageMap.get(targetId)).filter(Boolean);

    if (orderedMessages.length === 0) {
      return new Response('Not found', { status: 404 });
    }

    const firstMessage = orderedMessages[0];
    if (!firstMessage?.media) {
      return new Response('Not found', { status: 404 });
    }

    const mimeType = firstMessage.media.document?.mimeType || 'application/octet-stream';
    const totalSize = getTotalSize(orderedMessages);
    const rawRangeHeader = req.headers.get('range');
    const requestedRange = parseRangeHeader(rawRangeHeader, totalSize);

    if (rawRangeHeader && totalSize > 0 && requestedRange && requestedRange.start >= totalSize) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${totalSize}`,
          'Accept-Ranges': 'bytes',
          ...getCorsHeaders(req),
        },
      });
    }

    const effectiveRange = requestedRange && requestedRange.start < totalSize
      ? requestedRange
      : null;

    const headers: Record<string, string> = {
      'Content-Type': mimeType,
      'Content-Disposition': isDownload || !isSafeInlineType(mimeType)
        ? `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
        : 'inline',
      ...untrustedContentHeaders(mimeType),
      'Accept-Ranges': 'bytes',
      ...getCorsHeaders(req),
    };

    const segments = buildMessageSegments(orderedMessages);
    const responseStart = effectiveRange?.start ?? 0;
    const responseEnd = effectiveRange?.end ?? Math.max(totalSize - 1, 0);
    const responseLength = totalSize > 0 ? responseEnd - responseStart + 1 : 0;

    if (effectiveRange && totalSize > 0) {
      headers['Content-Range'] = `bytes ${responseStart}-${responseEnd}/${totalSize}`;
      headers['Content-Length'] = String(responseLength);
      logger.info('Serving partial stream', {
        start: responseStart,
        end: responseEnd,
        totalSize,
        isDownload,
        messageCount: orderedMessages.length,
      });
    } else if (totalSize > 0) {
      headers['Content-Length'] = String(totalSize);
    }

    const stream = new ReadableStream({
      async start(controller) {
        try {
          if (segments.length === 0) {
            controller.close();
            return;
          }

          let segmentIndex = 0;
          for (const segment of segments) {
            if (segment.end < responseStart || segment.start > responseEnd) {
              segmentIndex++;
              continue;
            }

            // Pause between segments to avoid Telegram MTProto flood/timeout
            if (segmentIndex > 0) {
              await new Promise(res => setTimeout(res, 500));
            }

            const segmentRangeStart = Math.max(responseStart, segment.start);
            const segmentRangeEnd = Math.min(responseEnd, segment.end);
            const offsetInSegment = segmentRangeStart - segment.start;
            const bytesToRead = segmentRangeEnd - segmentRangeStart + 1;
            let sentFromSegment = 0;

            const SEGMENT_MAX_RETRIES = 4;
            let segmentDone = false;
            for (let attempt = 0; attempt < SEGMENT_MAX_RETRIES && !segmentDone; attempt++) {
              if (attempt > 0) {
                // Wait longer on first retry to let gramjs finish reconnecting
                const delay = attempt === 1 ? 3000 : 2000 * attempt;
                logger.warn('Retrying segment after error', { segmentIndex, attempt, delay });
                await new Promise(res => setTimeout(res, delay));
              }
              try {
                // Always get a fresh client — after MTProto reconnect the old reference is dead
                const freshClient = await getTelegramClient();
                for await (const chunk of freshClient.iterDownload({
                  file: segment.message.media,
                  offset: bigInt(offsetInSegment + sentFromSegment),
                  requestSize: DOWNLOAD_REQUEST_SIZE,
                  limit: Math.ceil((bytesToRead - sentFromSegment) / DOWNLOAD_REQUEST_SIZE),
                  fileSize: bigInt(segment.size),
                })) {
                  const remaining = bytesToRead - sentFromSegment;
                  if (remaining <= 0) break;

                  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                  const sliced = buffer.byteLength > remaining ? buffer.subarray(0, remaining) : buffer;
                  controller.enqueue(sliced);
                  sentFromSegment += sliced.byteLength;

                  if (sentFromSegment >= bytesToRead) break;
                }
                segmentDone = true;
              } catch (segErr) {
                const msg = segErr instanceof Error ? segErr.message : String(segErr);
                logger.error('Segment download error', { segmentIndex, attempt, message: msg, sentFromSegment });
                if (attempt === SEGMENT_MAX_RETRIES - 1) throw segErr;
              }
            }

            segmentIndex++;
          }

          controller.close();
        } catch (error) {
          logger.error('Stream error', { message: error instanceof Error ? error.message : String(error) });
          controller.error(error);
        }
      }
    });

    return new Response(stream, {
      status: effectiveRange && totalSize > 0 ? 206 : 200,
      headers,
    });
  } catch (error) {
    logger.error('Error', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
