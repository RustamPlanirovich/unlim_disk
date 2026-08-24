import type { NextRequest } from "next/server";
import { createLogger } from "@/lib/logger";
import { checkItemAccess } from "@/lib/auth/access";
import { getFileByAnyId } from "@/lib/diskIndex/db";
import { resolveGroupId } from "@/lib/groups/storage";
import { canHaveCover, loadBookCover } from "@/lib/books/coverService";
import { coverCacheKey, withCoverCache } from "@/lib/books/coverCache";
import { getBookExtension } from "@/lib/books/textExtractor";

const logger = createLogger('extract-cover');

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

    // Dispatch by extension, not by MIME type: a DjVu upload arrives as
    // application/octet-stream as often as not.
    const extension = getBookExtension(file?.filename ?? '');
    if (canHaveCover(extension)) {
      return await serveBookCover(groupId, requestedIds[0]!, targetIds, extension, file?.size ?? null, startedAt);
    }

    return new Response("No cover found", { status: 404 });
  } catch (error) {
    logger.error('Cover extraction error', { message: describe(error) });
    return new Response(describe(error), { status: 500 });
  }
}

/**
 * Always an image, whatever the format: PDF used to be streamed whole so the
 * browser could render page one itself, which meant every card in the grid
 * pulled a book-sized file out of Telegram and cached nothing.
 */
async function serveBookCover(
  groupId: string,
  bookId: number,
  targetIds: number[],
  extension: string,
  sizeBytes: number | null,
  startedAt: number,
): Promise<Response> {
  const { cover, hit } = await withCoverCache(coverCacheKey(groupId, bookId), () =>
    loadBookCover(groupId, targetIds, extension, sizeBytes).catch((error: unknown) => {
      logger.error('Cover extraction failed', { id: bookId, extension, message: describe(error) });
      return null;
    }));

  const ms = Date.now() - startedAt;
  if (!cover) {
    logger.info('No cover', { id: bookId, extension, hit, ms });
    return new Response("No cover found", { status: 404 });
  }
  logger.info('Cover served', { id: bookId, extension, hit, ms, bytes: cover.buffer.length });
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}
