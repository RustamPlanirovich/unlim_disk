import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getTelegramClient } from "@/lib/telegram/client";
import { CustomFile } from "telegram/client/uploads";
import { Api } from "telegram";
import { addCachedMessages } from "@/lib/telegram/messageCache";
import { getRateLimiter } from "@/lib/upload/rateLimiter";
import { loadDiskIndex, saveDiskIndex } from "@/lib/diskIndex/storage";
import { addItem } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";

const STATE_FILE = path.join(process.cwd(), "data", "backup-state.json");

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function POST(req: Request) {
  try {
    // Block uploads during backup
    if (fs.existsSync(STATE_FILE)) {
      try {
        const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
        if (state.status === "running") {
          return NextResponse.json({ error: "Backup in progress — uploads are disabled" }, { status: 503 });
        }
      } catch {}
    }

    const formData = await req.formData();
    const file = formData.get('file') as File;
    const path = formData.get('path') as string || '/';
    const groupId = (formData.get('groupId') as string) || getActiveGroupId();

    if (!file || !groupId) {
      return NextResponse.json({ error: "No file or group ID provided" }, { status: 400 });
    }

    const chunkMetadataStr = formData.get('chunkMetadata') as string | null;

    // Extract folder path and filename from file.name (handles drag-and-drop folders)
    let finalPath = path;
    let finalFilename = file.name;

    if (file.name.includes('/')) {
      const parts = file.name.split('/');
      finalFilename = parts.pop() || file.name;
      const folderPath = parts.join('/');
      finalPath = path === '/' ? `/${folderPath}` : `${path}/${folderPath}`;
    }

    // Prepare metadata
    let metadataStr = "";
    if (chunkMetadataStr) {
      const chunkMeta = JSON.parse(chunkMetadataStr);
      chunkMeta.filename = finalFilename;
      chunkMeta.path = finalPath;
      metadataStr = JSON.stringify(chunkMeta);
    } else {
      metadataStr = JSON.stringify({ filename: finalFilename, path: finalPath });
    }
    
    const buffer = Buffer.from(await file.arrayBuffer());

    // Guard against empty buffers — Telegram's CustomFile requires data
    if (buffer.length === 0) {
      console.warn(`Skipping empty file: ${file.name}`);
      return NextResponse.json({ error: "File is empty (0 bytes)" }, { status: 400 });
    }

    const customFile = new CustomFile(file.name, buffer.length, "", buffer);

    // Apply rate limiting before upload
    const rateLimiter = getRateLimiter();
    const fileSizeMB = buffer.length / (1024 * 1024);
    await rateLimiter.waitForToken(fileSizeMB);

    // Retry loop for transient Telegram errors (disconnections during bulk transfers)
    let lastError: any;
    let sentMessage: any = null;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const client = await getTelegramClient();
        // Upload with an explicit large maxBufferSize so the library uses our
        // in-memory buffer instead of trying to read from CustomFile.path (which is "").
        const fileHandle = await client.uploadFile({
          file: customFile,
          workers: 1,
          maxBufferSize: buffer.length + 1,
        });
        sentMessage = await client.sendFile(groupId, {
          file: fileHandle,
          caption: metadataStr,
          forceDocument: true,
          attributes: [
            new Api.DocumentAttributeFilename({ fileName: finalFilename }),
          ],
        });

        // Add the new message to cache instead of invalidating
        if (sentMessage) {
          addCachedMessages([sentMessage]);

          // Update disk index
          if (!chunkMetadataStr) {
            try {
              const index = await loadDiskIndex(groupId);
              const doc = (sentMessage as any).media?.document;
              const size = parseInt(doc?.size || '0');
              const mimeType = doc?.mimeType || 'application/octet-stream';
              addItem(index, {
                id: (sentMessage as any).id,
                type: 'file',
                filename: finalFilename,
                path: finalPath,
                size,
                mimeType,
                date: (sentMessage as any).date,
              });
              await saveDiskIndex(index, groupId);
            } catch (e) {
              console.warn('[upload] Failed to update disk index:', e);
            }
          }
        }

        return NextResponse.json({ success: true });
      } catch (err: any) {
        lastError = err;

        // Handle FloodWaitError from Telegram
        if (err.errorMessage === 'FLOOD_WAIT' || err.message?.includes('FLOOD_WAIT')) {
          const waitSeconds = err.seconds || 60;
          console.warn(`[Upload] FloodWaitError: waiting ${waitSeconds}s before retry`);
          rateLimiter.applyBackoff(waitSeconds);
          await sleep(waitSeconds * 1000);
          // Retry immediately after waiting
          continue;
        }

        console.warn(`Upload attempt ${attempt}/${MAX_RETRIES} failed for "${file.name}": ${err.message}`);
        if (attempt < MAX_RETRIES) {
          await sleep(RETRY_DELAY_MS * attempt);
        }
      }
    }

    console.error("Error uploading file after retries:", lastError);
    return NextResponse.json({ error: lastError.message }, { status: 500 });
  } catch (error: any) {
    console.error("Error uploading file:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
