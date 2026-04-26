import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { getTrash, restoreItems, purgeExpired, purgeByIds } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";
import { handleApiError } from "@/lib/api-error";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export async function GET() {
  try {
    const groupId = getActiveGroupId();
    if (!groupId) return NextResponse.json({ error: "No active group" }, { status: 400 });

    const rows = getTrash(groupId);
    const now = Date.now();
    const items = rows.map((row: any) => ({
      id: row.id,
      type: row.type,
      name: row.name,
      path: row.path,
      size: row.size,
      mimeType: row.mime_type,
      date: row.date,
      deletedAt: row.deleted_at,
      daysLeft: Math.max(0, Math.ceil((row.deleted_at + THIRTY_DAYS_MS - now) / (24 * 60 * 60 * 1000))),
    }));

    return NextResponse.json({ items });
  } catch (error) {
    return handleApiError(error, 'trash GET');
  }
}

export async function POST(req: Request) {
  try {
    const { action, ids } = await req.json();
    const groupId = getActiveGroupId();
    if (!groupId) return NextResponse.json({ error: "No active group" }, { status: 400 });

    if (action === 'restore') {
      if (!ids || ids.length === 0) return NextResponse.json({ error: "Missing ids" }, { status: 400 });
      restoreItems(groupId, ids);
      return NextResponse.json({ success: true });
    }

    if (action === 'purge') {
      const client = await getTelegramClient();
      let telegramIds: number[];

      if (ids && ids.length > 0) {
        telegramIds = ids;
        purgeByIds(groupId, ids);
      } else {
        telegramIds = purgeExpired(groupId);
      }

      if (telegramIds.length > 0) {
        await client.invoke(new Api.channels.DeleteMessages({ channel: groupId, id: telegramIds }));
        invalidateMessageCache();
      }

      return NextResponse.json({ success: true, purged: telegramIds.length });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return handleApiError(error, 'trash POST');
  }
}
