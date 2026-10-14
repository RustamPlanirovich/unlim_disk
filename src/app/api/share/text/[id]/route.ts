import type { NextRequest } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { getItemById } from "@/lib/diskIndex/db";
import { validateShareToken } from "@/lib/shareTokens/storage";
import { createLogger } from "@/lib/logger";

const logger = createLogger('share-text');

/**
 * Text notes are small; anything past this is not what a text link is for, and
 * the body is held in memory while it is sent.
 */
const MAX_SHARED_TEXT_BYTES = 5 * 1024 * 1024;

/**
 * Public view of one text file, behind a file share token.
 *
 * This used to take nothing but the message id: any id on the main disk, a
 * personal file or a video included, came back to whoever asked, so a loop over
 * ids read out the whole disk. It now answers only for the file the token was
 * minted for, on the disk the token names.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const messageId = Number(id);
    if (!Number.isInteger(messageId) || messageId <= 0) {
      return new Response("Invalid id", { status: 400 });
    }

    const token = new URL(req.url).searchParams.get('token');
    const shareToken = token !== null && token !== '' ? validateShareToken(token) : null;
    if (shareToken?.targetType !== 'file' || shareToken.fileId !== messageId) {
      return new Response("Not found", { status: 404 });
    }

    const item = await getItemById(shareToken.groupId, messageId);
    if (item?.type !== 'file') {
      return new Response("Not found", { status: 404 });
    }
    if (item.isChunked === true || (item.size ?? 0) > MAX_SHARED_TEXT_BYTES) {
      return new Response("File is too large to share as text", { status: 413 });
    }

    const client = await getTelegramClient();
    const [message] = await client.getMessages(shareToken.groupId, { ids: [messageId] });
    if (!message?.media) {
      return new Response("Not found", { status: 404 });
    }

    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of client.iterDownload({ file: message.media, requestSize: 1024 * 1024 })) {
      received += chunk.length;
      if (received > MAX_SHARED_TEXT_BYTES) {
        return new Response("File is too large to share as text", { status: 413 });
      }
      chunks.push(Buffer.from(chunk));
    }

    const filename = item.filename || `note-${messageId}.txt`;
    return new Response(new Uint8Array(Buffer.concat(chunks)), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "X-Content-Type-Options": "nosniff",
        // The link is public, the content is not: no shared cache may keep it
        // past the token's revocation.
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    logger.error('Error sharing text file', { message: error instanceof Error ? error.message : String(error) });
    return new Response("Internal error", { status: 500 });
  }
}
