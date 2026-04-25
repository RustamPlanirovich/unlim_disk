import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { loadDiskIndex, saveDiskIndex } from "@/lib/diskIndex/storage";
import { removeItems } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";

export async function POST(req: Request) {
  try {
    const { id, ids } = await req.json();
    const groupId = getActiveGroupId();

    const idsToDelete = ids || (id ? [id] : []);

    if (!groupId || idsToDelete.length === 0) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    await client.invoke(
      new Api.channels.DeleteMessages({
        channel: groupId,
        id: idsToDelete,
      })
    );

    invalidateMessageCache();

    try {
      const index = await loadDiskIndex(groupId);
      removeItems(index, idsToDelete);
      await saveDiskIndex(index, groupId);
    } catch (e) {
      console.warn('[delete] Failed to update disk index:', e);
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Error deleting file:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
