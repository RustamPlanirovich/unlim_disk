import { NextResponse, type NextRequest } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { validateFolderName, validatePath, ValidationError } from "@/lib/core/validation";
import { addFolder } from "@/lib/diskIndex/operations";
import { resolveGroupId } from "@/lib/groups/storage";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { name, path = '/', groupId: requestedGroupId } = await req.json();
    // The disk being browsed. A new folder may still default to the active
    // disk — it touches no existing id — but the drive now always names one:
    // without it a folder made while viewing disk B appeared on disk A.
    const groupId = resolveGroupId(requestedGroupId);
    if (groupId === null) {
      return NextResponse.json({ error: "Unknown groupId" }, { status: 400 });
    }

    if (!name) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const validatedName = validateFolderName(name);
    const validatedPath = validatePath(path);
    const client = await getTelegramClient();
    const metadata = JSON.stringify({ type: "folder", name: validatedName, path: validatedPath });

    const sentMessage = await client.sendMessage(groupId, {
      message: metadata,
    });
    invalidateMessageCache();

    const msgId = (sentMessage as any)?.id ?? 0;
    const date = (sentMessage as any)?.date || Math.floor(Date.now() / 1000);
    await addFolder(groupId, validatedName, validatedPath, msgId, date);
    notifyUploadCreated(validatedName, validatedPath, 'folder-create').catch(() => {});

    return NextResponse.json({ success: true, folder: { name: validatedName, path: validatedPath } });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
