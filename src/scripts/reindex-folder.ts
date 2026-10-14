import "@/lib/env";
import { getTelegramClient } from "@/lib/telegram/client";
import { getActiveGroupId } from "@/lib/groups/storage";
import { addFolder, addItem } from "@/lib/diskIndex/operations";
import { ensureFolderRowsForPaths, isCompleteChunkSet } from "@/lib/diskIndex/db";
import { backupCurrentDiskDb } from "@/lib/diskIndex/storage";
import type { DiskIndexFileItem } from "@/lib/diskIndex/types";

/**
 * Re-reads one folder's messages from Telegram into the index.
 *
 * It follows the rebuild's rules, not its own: a chunked file is indexed only
 * when its parts run 0..n-1 without a gap and n is what the captions announce
 * (isCompleteChunkSet, the same rule as the rebuild's SQL). Every set used to be
 * accepted, so an interrupted upload came back as a file with its full size and
 * half its bytes. Folder messages under the path are indexed too, and the write
 * layer gives every path a file lands at a folder row — before, a reindex could
 * fill a folder nobody could open.
 */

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
  const folders: Array<{ id: number; name: string; path: string; date: number; owner?: string }> = [];
  const chunked = new Map<string, DiskIndexFileItem & {
    chunks: Array<{ index: number; id: number }>;
    expected: number | null;
  }>();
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
    // The same caption, read through a typed view for the fields added here.
    const caption = metadata as Record<string, unknown>;
    const folderName = caption["name"];
    if (media === null || media === undefined) {
      if (caption["type"] === "folder" && typeof folderName === "string" && folderName !== "") {
        const owner = caption["owner"];
        const parentPath = caption["path"];
        folders.push({
          id: Number(msg.id),
          name: folderName,
          path: normalizeFolderPath(typeof parentPath === "string" && parentPath !== "" ? parentPath : "/"),
          date: Number(msg.date) > 0 ? Number(msg.date) : Math.floor(Date.now() / 1000),
          ...(typeof owner === "string" ? { owner } : {}),
        });
      }
      continue;
    }
    if (!media || (!media.document && !media.photo)) {
      continue;
    }

    // The backup link a copy's caption carries; without it a reindexed copy
    // would be matched by name again, which is what the link replaced.
    const linkGroup = caption["sourceGroupId"];
    const linkMessage = caption["sourceMessageId"];
    const link = {
      ...(typeof linkGroup === "string" ? { sourceGroupId: linkGroup } : {}),
      ...(typeof linkMessage === "number" ? { sourceMessageId: linkMessage } : {}),
    };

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
          ...link,
          chunks: [],
          expected: null,
        };
        chunked.set(uploadId, item);
      }
      item.chunks.push({ index: Number(metadata.chunkIndex ?? 0), id: Number(msg.id) });
      // The largest announced count, as the rebuild's MAX(total_chunks) takes it.
      const announced = Number(caption["totalChunks"]);
      if (Number.isInteger(announced) && announced > 0) item.expected = Math.max(item.expected ?? 0, announced);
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
      ...link,
    });
  }

  const incomplete: Array<{ filename: string; path: string; found: number; expected: number | null }> = [];
  const chunkedFiles: DiskIndexFileItem[] = [];
  for (const { chunks, expected, ...item } of chunked.values()) {
    chunks.sort((a, b) => a.index - b.index);
    if (!isCompleteChunkSet(chunks.map(chunk => chunk.index), expected)) {
      // Its parts stay in the group; they are just not presented as a file.
      incomplete.push({ filename: item.filename, path: item.path, found: chunks.length, expected });
      continue;
    }
    chunkedFiles.push({ ...item, id: chunks[0]?.id ?? item.id, chunkIds: chunks.map(chunk => chunk.id) });
  }

  // Parents before children, so each folder's own parent row is in place.
  folders.sort((a, b) => a.path.split("/").length - b.path.split("/").length);
  for (const folder of folders) {
    await addFolder(groupId, folder.name, folder.path, folder.id, folder.date, folder.owner);
  }

  const files = [...singleFiles, ...chunkedFiles];
  for (const item of files) {
    await addItem(groupId, item);
  }
  // The folder being reindexed exists even when nothing turned up in it.
  const ensured = await ensureFolderRowsForPaths(groupId, [folderPath]);

  const changed = files.length > 0 || folders.length > 0 || ensured.created > 0 || ensured.revived > 0;
  if (shouldBackup && changed) {
    await backupCurrentDiskDb(groupId);
  }

  console.log(JSON.stringify({
    groupId,
    folderPath,
    scanned,
    indexed: files.length,
    folders: folders.length,
    incompleteChunkedSkipped: incomplete.length,
    incomplete: incomplete.slice(0, 20),
    backedUp: shouldBackup && changed,
  }, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
