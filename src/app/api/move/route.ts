import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { validatePath, validateFilename, ValidationError } from "@/lib/core/validation";
import { loadDiskIndex, saveDiskIndex } from "@/lib/diskIndex/storage";
import { moveItems } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";

export async function POST(req: Request) {
  try {
    const { id, ids, filename, newPath } = await req.json();
    const groupId = getActiveGroupId();

    const idsToMove = ids || (id ? [id] : []);

    if (idsToMove.length === 0 || !filename || newPath === undefined) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const validatedFilename = validateFilename(filename);
    const validatedPath = validatePath(newPath);

    const client = await getTelegramClient();

    const messages = await client.getMessages(groupId, { ids: idsToMove });
    
    for (const msg of messages) {
      let parsed: any = {};
      try {
        if (msg.message) parsed = JSON.parse(msg.message);
      } catch (e) {
        parsed = { filename: validatedFilename };
      }

      parsed.path = validatedPath;
      // Only set filename if it's not a chunk, or if you want to alter the chunk's filename too.
      // Actually we just retain filename. If it's a chunk, its `originalFilename` might be the one we want to edit.
      if (parsed.uploadId) {
         parsed.originalFilename = validatedFilename;
      } else {
         parsed.filename = validatedFilename;
      }

      await client.invoke(
        new Api.messages.EditMessage({
          peer: groupId,
          id: msg.id,
          message: JSON.stringify(parsed),
        })
      );
    }

    invalidateMessageCache();

    try {
      const index = await loadDiskIndex(groupId);
      moveItems(index, idsToMove, validatedPath, validatedFilename);
      await saveDiskIndex(index, groupId);
    } catch (e) {
      console.warn('[move] Failed to update disk index:', e);
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Error moving file:", error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
