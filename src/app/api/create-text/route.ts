import { NextResponse } from "next/server";
import { CustomFile } from "telegram/client/uploads";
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
import { getActiveGroupId } from "@/lib/groups/storage";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";

export async function POST(req: Request) {
  try {
    const { filename, path = "/", content = "" } = await req.json();
    const groupId = getActiveGroupId();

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
    }

    return NextResponse.json({
      success: true,
      file: {
        id: sentMessage?.id,
        filename: validatedFilename,
        path: validatedPath,
        size: buffer.byteLength,
        mimeType: "text/plain",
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
