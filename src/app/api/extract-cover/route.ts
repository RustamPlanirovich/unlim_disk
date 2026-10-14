import type { NextRequest } from "next/server";
import { createLogger } from "@/lib/logger";
import { checkItemAccess } from "@/lib/auth/access";
import { getFileByAnyId } from "@/lib/diskIndex/db";
import { resolveGroupId } from "@/lib/groups/storage";
import { canHaveCover, loadBookCover } from "@/lib/books/coverService";
import { coverCacheKey, withCoverCache } from "@/lib/books/coverCache";
import { getBookExtension } from "@/lib/books/textExtractor";
import { untrustedContentHeaders } from "@/lib/http/untrustedContent";

const logger = createLogger('extract-cover');

/**
 * How long a failed extraction is left alone before it is tried again.
 *
 * A failure is not an answer: a FLOOD_WAIT or a dropped connection used to be
 * written to the disk cache as "this book has no cover", for good and for every
 * reader. It is now remembered only here, briefly, so a file that fails every
 * time does not cost a Telegram download on every page view either.
 */
const FAILURE_BACKOFF_MS = 10 * 60 * 1000;
const MAX_REMEMBERED_FAILURES = 2000;
const recentFailures = new Map<string, number>();

function inFailureBackoff(key: string): boolean {
  const until = recentFailures.get(key);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  recentFailures.delete(key);
  return false;
}

function rememberFailure(key: string): void {
  if (recentFailures.size >= MAX_REMEMBERED_FAILURES) {
    const oldest = recentFailures.keys().next().value;
    if (oldest !== undefined) recentFailures.delete(oldest);
  }
  recentFailures.set(key, Date.now() + FAILURE_BACKOFF_MS);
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
    if (item?.type !== 'file') {
      return new Response("No cover found", { status: 404 });
    }

    // The messages to read come from the index, never from the request. The
    // cover is cached under the book for every reader, and `ids` used to be
    // taken as given: any id the caller could open, followed by any other
    // messages, put somebody else's image on that book for everyone.
    const targetIds = item.isChunked === true && item.chunkIds?.length ? item.chunkIds : [item.id];

    // Dispatch by extension, not by MIME type: a DjVu upload arrives as
    // application/octet-stream as often as not.
    const extension = getBookExtension(item.filename ?? '');
    if (canHaveCover(extension)) {
      return await serveBookCover(groupId, item.id, targetIds, extension, item.size ?? null, startedAt);
    }

    return new Response("No cover found", { status: 404 });
  } catch (error) {
    logger.error('Cover extraction error', { message: describe(error) });
    return new Response("Internal error", { status: 500 });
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
  const key = coverCacheKey(groupId, bookId);
  if (inFailureBackoff(key)) {
    return new Response("Cover temporarily unavailable", { status: 503, headers: { 'Retry-After': '600' } });
  }

  let result: Awaited<ReturnType<typeof withCoverCache>>;
  try {
    // A throw leaves the disk cache untouched; only a resolved `null` — the
    // extractor's "there is no cover" — is stored as a miss.
    result = await withCoverCache(key, () => loadBookCover(groupId, targetIds, extension, sizeBytes));
  } catch (error) {
    logger.error('Cover extraction failed', { id: bookId, extension, message: describe(error) });
    rememberFailure(key);
    return new Response("Cover temporarily unavailable", { status: 503, headers: { 'Retry-After': '600' } });
  }
  const { cover, hit } = result;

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
      ...untrustedContentHeaders(mimeType),
    },
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}
