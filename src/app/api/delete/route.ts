import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { removeItems } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { handleApiError } from "@/lib/api-error";

export async function POST(req: Request) {
  try {
    const { id, ids } = await req.json();
    const groupId = getActiveGroupId();
    const idsToDelete = ids || (id ? [id] : []);

    if (!groupId || idsToDelete.length === 0) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();
    await client.invoke(new Api.channels.DeleteMessages({ channel: groupId, id: idsToDelete }));
    invalidateMessageCache();
    removeItems(groupId, idsToDelete);
    notifyUploadCreated(`Deleted ${idsToDelete.length} item(s)`, '/', 'delete').catch(() => {});

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error, 'delete POST');
  }
}
