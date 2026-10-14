import { NextResponse, type NextRequest } from "next/server";
import { CustomFile } from "@/lib/telegram/gramjs";
import { addCachedMessages } from "@/lib/telegram/messageCache";
import { getTelegramClient } from "@/lib/telegram/client";
import { createLogger } from "@/lib/logger";

const logger = createLogger('create-text');
import {
  validateFilename,
  validateFileSize,
  validatePath,
  ValidationError,
} from "@/lib/core/validation";
import { resolveGroupId } from "@/lib/groups/storage";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { addItem } from "@/lib/diskIndex/operations";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { filename, path = "/", content = "", groupId: requestedGroupId } = await req.json();
    // See /api/create-folder: creating may default, but the editor names the disk.
    const groupId = resolveGroupId(requestedGroupId);
    if (groupId === null) {
      return NextResponse.json({ error: "Unknown groupId" }, { status: 400 });
    }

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
    });

    const customFile = new CustomFile(validatedFilename, buffer.byteLength, "", buffer);
    const client = await getTelegramClient();
    const sentMessage = await client.sendFile(groupId, {
      file: customFile,
      caption: metadata,
      forceDocument: true,
    });

    if (sentMessage) {
      addCachedMessages([sentMessage as any]);
      notifyUploadCreated(validatedFilename, validatedPath, 'text-create').catch(() => {});
      try {
        await addItem(groupId, {
          id: (sentMessage as any).id,
          type: 'file',
          filename: validatedFilename,
          path: validatedPath,
          size: buffer.byteLength,
          mimeType: "text/plain",
          date: (sentMessage as any).date || Math.floor(Date.now() / 1000),
        });
      } catch (indexErr: any) {
        logger.error('Failed to index created text file', { message: indexErr?.message || String(indexErr) });
      }
    }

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

    logger.error('Error creating text file', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
