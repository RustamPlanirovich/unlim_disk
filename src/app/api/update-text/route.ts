import { NextResponse, type NextRequest } from "next/server";
import { CustomFile } from "@/lib/telegram/gramjs";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { getTelegramClient } from "@/lib/telegram/client";
import { createLogger } from "@/lib/logger";

const logger = createLogger('update-text');
import {
  validateFilename,
  validateFileSize,
  validatePath,
  ValidationError,
} from "@/lib/core/validation";
import { requireNamedGroupId } from "@/lib/groups/storage";
import { addItem, removeItems } from "@/lib/diskIndex/operations";
import { getItemById } from "@/lib/diskIndex/db";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { id, filename, path = "/", content = "", groupId: requestedGroupId } = await req.json();
    // Saving replaces the old message, revoked, so the id must name the file on
    // the disk it is actually on: with the active disk assumed, saving a note
    // opened from a secondary disk deleted whatever the active one held there.
    const groupId = requireNamedGroupId(requestedGroupId);
    if (groupId === null) {
      return NextResponse.json({ error: "groupId is required" }, { status: 400 });
    }

    const previousId = Number(id);
    if (!Number.isInteger(previousId) || previousId <= 0) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    // Only a text file is replaced. The id used to be deleted unseen — any
    // message, a book or another user's upload, went with a revoke.
    const previous = await getItemById(groupId, previousId);
    if (previous?.type !== 'file') {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }
    const isText = previous.mimeType.startsWith('text/') || previous.filename.toLowerCase().endsWith('.txt');
    if (previous.isChunked === true || !isText) {
      return NextResponse.json({ error: "Only text files can be edited" }, { status: 400 });
    }
    // A personal note stays personal: the replacement used to be written with
    // no owner, which made it a shared file.
    const owner = previous.owner;

    const validatedFilename = validateFilename(
      String(filename).endsWith(".txt") ? String(filename) : `${String(filename)}.txt`
    );
    const validatedPath = validatePath(String(path));
    const textContent = typeof content === "string" ? content : String(content ?? "");
    const buffer = Buffer.from(textContent, "utf-8");

    validateFileSize(buffer.byteLength);

    const metadata = JSON.stringify({
      filename: validatedFilename,
      path: validatedPath,
      mimeType: "text/plain",
      size: buffer.byteLength,
      shareType: "text",
      ...(owner !== undefined ? { owner } : {}),
    });

    const client = await getTelegramClient();
    const customFile = new CustomFile(validatedFilename, buffer.byteLength, "", buffer);
    const sentMessage = await client.sendFile(groupId, {
      file: customFile,
      caption: metadata,
      forceDocument: true,
    });

    invalidateMessageCache();

    // The new row first, the old message last: a failure in between leaves two
    // copies of the note, never none.
    await addItem(groupId, {
      id: (sentMessage as any).id,
      type: 'file',
      filename: validatedFilename,
      path: validatedPath,
      size: buffer.byteLength,
      mimeType: "text/plain",
      date: (sentMessage as any).date || Math.floor(Date.now() / 1000),
      ...(owner !== undefined ? { owner } : {}),
    });
    await client.deleteMessages(groupId, [previousId], { revoke: true });
    invalidateMessageCache();
    await removeItems(groupId, [previousId]);

    return NextResponse.json({
      success: true,
      file: {
        id: sentMessage?.id,
        filename: validatedFilename,
        path: validatedPath,
        size: buffer.byteLength,
        mimeType: "text/plain",
        groupId,
      },
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    logger.error('Error updating text file', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
