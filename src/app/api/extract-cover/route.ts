import type { NextRequest } from "next/server";
import type { Api } from "telegram";
import { getTelegramClient } from "@/lib/telegram/client";
import { createLogger } from "@/lib/logger";
import { checkItemAccess } from "@/lib/auth/access";
import { getFileByAnyId } from "@/lib/diskIndex/db";
import { resolveGroupId } from "@/lib/groups/storage";
import { loadEpubCover } from "@/lib/books/coverService";
import { coverCacheKey, withCoverCache } from "@/lib/books/coverCache";

const logger = createLogger('extract-cover');

interface FilePart {
  media: Api.TypeMessageMedia;
  size: number;
}

export async function GET(req: NextRequest) {
  const startedAt = Date.now();
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const idsParam = searchParams.get('ids');
    // Was the env group, which is the active disk and nothing else: a cover for
    // a book on a secondary disk therefore rendered whatever file shared its id
    // on the primary one, or nothing. checkItemAccess below gates the disk.
    const groupId = resolveGroupId(searchParams.get('groupId'));

    if ((!id && !idsParam) || !groupId) {
      return new Response("Missing params", { status: 400 });
    }

    const requestedIds = (idsParam ? idsParam.split(',') : [id]).map(Number);
    if (!requestedIds.length || requestedIds.some(tid => !Number.isInteger(tid))) {
      return new Response("Invalid params", { status: 400 });
    }

    const access = await checkItemAccess(req, groupId, requestedIds[0]!, { byAnyId: true });
    if (!access.ok) {
      return new Response(access.error, { status: access.status });
    }

    const item = await getFileByAnyId(groupId, requestedIds[0]!);
    const file = item?.type === 'file' ? item : null;

    // The index already knows the type and the chunk layout, so a cached cover
    // can be answered without touching Telegram at all.
    const targetIds = idsParam !== null
      ? requestedIds
      : (file?.isChunked === true && file.chunkIds?.length ? file.chunkIds : requestedIds);

    if (file?.mimeType === 'application/epub+zip') {
      return await serveEpubCover(groupId, requestedIds[0]!, targetIds, startedAt);
    }

    if (file?.mimeType === 'application/pdf') {
      const client = await getTelegramClient();
      const parts = await loadParts(client, groupId, targetIds);
      if (parts.length === 0) return new Response("Not found", { status: 404 });
      // Streamed rather than buffered: these files run to hundreds of megabytes
      // and a grid of covers used to load every one of them into memory at once.
      return new Response(streamParts(client, parts), {
        headers: {
          'Content-Type': 'application/pdf',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }

    return new Response("No cover found", { status: 404 });
  } catch (error) {
    logger.error('Cover extraction error', { message: describe(error) });
    return new Response(describe(error), { status: 500 });
  }
}

async function serveEpubCover(
  groupId: string,
  bookId: number,
  targetIds: number[],
  startedAt: number,
): Promise<Response> {
  const { cover, hit } = await withCoverCache(coverCacheKey(groupId, bookId), () =>
    loadEpubCover(groupId, targetIds).catch((error: unknown) => {
      logger.error('EPUB cover extraction failed', { id: bookId, message: describe(error) });
      return null;
    }));

  const ms = Date.now() - startedAt;
  if (!cover) {
    logger.info('No EPUB cover', { id: bookId, hit, ms });
    return new Response("No cover found", { status: 404 });
  }
  logger.info('EPUB cover served', { id: bookId, hit, ms, bytes: cover.buffer.length });
  return imageResponse(cover.buffer, cover.mimeType);
}

function imageResponse(buffer: Buffer, mimeType: string): Response {
  return new Response(new Uint8Array(buffer), {
    headers: {
      'Content-Type': mimeType,
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

async function loadParts(
  client: Awaited<ReturnType<typeof getTelegramClient>>,
  groupId: string,
  targetIds: number[],
): Promise<FilePart[]> {
  const messages = await client.getMessages(groupId, { ids: targetIds });
  const byId = new Map<number, Api.Message>();
  for (const message of messages) if (message) byId.set(message.id, message);

  const parts: FilePart[] = [];
  for (const targetId of targetIds) {
    const message = byId.get(targetId);
    if (!message?.media) continue;
    parts.push({ media: message.media, size: readDocumentSize(message) });
  }
  return parts;
}

/** Streams every part straight to the client without holding the file in memory. */
function streamParts(
  client: Awaited<ReturnType<typeof getTelegramClient>>,
  parts: FilePart[],
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const part of parts) {
          for await (const chunk of client.iterDownload({ file: part.media, requestSize: 256 * 1024 })) {
            controller.enqueue(new Uint8Array(Buffer.from(chunk)));
          }
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
}

function readDocumentSize(message: Api.Message): number {
  const raw = (message as { document?: { size?: unknown } }).document?.size;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'bigint') return Number(raw);
  if (raw !== null && typeof raw === 'object' && 'toJSNumber' in raw) {
    return (raw as { toJSNumber: () => number }).toJSNumber();
  }
  return 0;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}
