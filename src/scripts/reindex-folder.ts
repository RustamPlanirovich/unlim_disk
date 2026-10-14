import "@/lib/env";
import { getTelegramClient } from "@/lib/telegram/client";
import { getActiveGroupId } from "@/lib/groups/storage";
import { addItem } from "@/lib/diskIndex/operations";
import { backupCurrentDiskDb } from "@/lib/diskIndex/storage";
import type { DiskIndexFileItem } from "@/lib/diskIndex/types";

function normalizeFolderPath(value: string): string {
  if (!value || value === "/") return "/";
  const trimmed = value.replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function isInsideFolder(pathValue: string, folderPath: string): boolean {
  const normalizedPath = normalizeFolderPath(pathValue);
  const normalizedFolder = normalizeFolderPath(folderPath);
  return normalizedPath === normalizedFolder || normalizedPath.startsWith(`${normalizedFolder}/`);
}

function readDocumentFilename(doc: any): string | undefined {
  return doc?.attributes?.find((attr: any) => attr.className === "DocumentAttributeFilename")?.fileName;
}

async function main() {
  const folderPath = normalizeFolderPath(process.argv[2] || "");
  if (!folderPath || folderPath === "/") {
    throw new Error("Usage: npx tsx src/scripts/reindex-folder.ts /absolute/folder/path [groupId] [--no-backup]");
  }

  const groupIdArg = process.argv.find(arg => arg.startsWith("--group="))?.slice("--group=".length);
  const positionalGroupId = process.argv[3]?.startsWith("--") ? undefined : process.argv[3];
  const groupId = groupIdArg || positionalGroupId || getActiveGroupId();
  const shouldBackup = !process.argv.includes("--no-backup");

  const client = await getTelegramClient();
  const singleFiles: DiskIndexFileItem[] = [];
  const chunked = new Map<string, DiskIndexFileItem & { chunks: Array<{ index: number; id: number }> }>();
  let scanned = 0;

  for await (const msg of client.iterMessages(groupId, { waitTime: 1 })) {
    scanned++;

    let metadata: any = null;
    try {
      metadata = msg.message ? JSON.parse(msg.message) : null;
    } catch {
      continue;
    }

    if (!metadata || typeof metadata !== "object" || !isInsideFolder(String(metadata.path || "/"), folderPath)) {
      continue;
    }

    const media: any = msg.media;
    if (!media || (!media.document && !media.photo)) {
      continue;
    }

    const doc = media.document;
    const photo = media.photo;
    const size = Number.parseInt(String(doc?.size || metadata.originalSize || 0), 10) || 0;
    const mimeType = metadata.mimeType || doc?.mimeType || (photo ? "image/jpeg" : "application/octet-stream");
    const filename = metadata.originalFilename || metadata.filename || readDocumentFilename(doc) || (photo ? `Photo_${msg.id}.jpg` : "Unknown");
    const path = normalizeFolderPath(String(metadata.path || "/"));
    const date = Number(msg.date) || Math.floor(Date.now() / 1000);

    if (metadata.uploadId) {
      const uploadId = String(metadata.uploadId);
      let item = chunked.get(uploadId);
      if (!item) {
        item = {
          id: Number(msg.id),
          type: "file",
          filename,
          path,
          description: metadata.description,
          author: metadata.author,
          year: metadata.year,
          coverUrl: metadata.coverUrl,
          category: metadata.category,
          owner: metadata.owner,
          tags: metadata.tags,
          isBroken: Boolean(metadata.isBroken),
          size: Number(metadata.originalSize || size),
          date,
          mimeType,
          isChunked: true,
          chunks: [],
        };
        chunked.set(uploadId, item);
      }
      item.chunks.push({ index: Number(metadata.chunkIndex ?? 0), id: Number(msg.id) });
      continue;
    }

    singleFiles.push({
      id: Number(msg.id),
      type: "file",
      filename,
      path,
      description: metadata.description,
      author: metadata.author,
      year: metadata.year,
      coverUrl: metadata.coverUrl,
      category: metadata.category,
      owner: metadata.owner,
      tags: metadata.tags,
      isBroken: Boolean(metadata.isBroken),
      size,
      date,
      mimeType,
    });
  }

  const chunkedFiles = [...chunked.values()].map(({ chunks, ...item }) => {
    chunks.sort((a, b) => a.index - b.index);
    return { ...item, id: chunks[0]?.id ?? item.id, chunkIds: chunks.map(chunk => chunk.id) };
  });

  const files = [...singleFiles, ...chunkedFiles];
  for (const item of files) {
    await addItem(groupId, item);
  }

  if (shouldBackup && files.length > 0) {
    await backupCurrentDiskDb(groupId);
  }

  console.log(JSON.stringify({ groupId, folderPath, scanned, indexed: files.length, backedUp: shouldBackup && files.length > 0 }, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
