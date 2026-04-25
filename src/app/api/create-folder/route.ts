import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { validateFolderName, validatePath, ValidationError } from "@/lib/core/validation";
import { loadDiskIndex, saveDiskIndex } from "@/lib/diskIndex/storage";
import { addFolder } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";

export async function POST(req: Request) {
  try {
    const { name, path = '/' } = await req.json();
    const groupId = getActiveGroupId();

    if (!name) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const validatedName = validateFolderName(name);
    const validatedPath = validatePath(path);

    const client = await getTelegramClient();

    const metadata = JSON.stringify({ type: "folder", name: validatedName, path: validatedPath });

    // Send a regular text message to act as a folder
    const sent = await client.invoke(
      new Api.messages.SendMessage({
        peer: groupId,
        message: metadata,
      })
    );

    invalidateMessageCache();

    try {
      const index = await loadDiskIndex(groupId);
      const msgId = (sent as any).updates?.find((u: any) => u.id)?.id ?? (sent as any).id ?? 0;
      addFolder(index, validatedName, validatedPath, msgId, Math.floor(Date.now() / 1000));
      await saveDiskIndex(index, groupId);
    } catch (e) {
      console.warn('[create-folder] Failed to update disk index:', e);
    }

    return NextResponse.json({ success: true, folder: { name: validatedName, path: validatedPath } });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Error creating folder:", error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
