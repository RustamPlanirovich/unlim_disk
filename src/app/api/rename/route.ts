import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { renameItem } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";
import { loadDiskIndex } from "@/lib/diskIndex/storage";
import { handleApiError } from "@/lib/api-error";

export async function POST(req: Request) {
  try {
    const { id, newName } = await req.json();
    const groupId = getActiveGroupId();

    if (!id || !newName) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    // For chunked files we need to update all chunk messages
    const index = await loadDiskIndex(groupId);
    const allItems = Object.values(index.items).flat();
    const item = allItems.find(i => i.id === id && i.type === 'file') as any;

    const idsToUpdate: number[] = item?.isChunked && item?.chunkIds?.length
      ? item.chunkIds
      : [id];

    const messages = await client.getMessages(groupId, { ids: idsToUpdate });
    for (const msg of messages) {
      let parsed: any = {};
      try {
        if (msg.message) parsed = JSON.parse(msg.message);
      } catch {
        parsed = {};
      }

      // Preserve chunk metadata — update originalFilename for chunks, filename for regular
      if (parsed.uploadId) {
        parsed.originalFilename = newName;
      } else {
        parsed.filename = newName;
      }

      await client.invoke(new Api.messages.EditMessage({
        peer: groupId,
        id: msg.id,
        message: JSON.stringify(parsed),
      }));
    }

    invalidateMessageCache();
    renameItem(groupId, id, newName);

    return NextResponse.json({ success: true, newName });
  } catch (error) {
    return handleApiError(error, 'rename POST');
  }
}
