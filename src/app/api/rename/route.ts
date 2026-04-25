import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { loadDiskIndex, saveDiskIndex } from "@/lib/diskIndex/storage";
import { renameItem } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";

export async function POST(req: Request) {
  try {
    const { id, newName, path = '/' } = await req.json();
    const groupId = getActiveGroupId();

    if (!id || !newName) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    // The metadata JSON replaces the caption completely
    const newMetadata = JSON.stringify({ filename: newName, path });

    // Telegram allows editing captions of messages
    await client.invoke(
      new Api.messages.EditMessage({
        peer: groupId,
        id: id,
        message: newMetadata, // changing caption
      })
    );

    invalidateMessageCache();

    try {
      const index = await loadDiskIndex(groupId);
      renameItem(index, id, newName);
      await saveDiskIndex(index, groupId);
    } catch (e) {
      console.warn('[rename] Failed to update disk index:', e);
    }

    return NextResponse.json({ success: true, newName });
  } catch (error: any) {
    console.error("Error renaming file:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
