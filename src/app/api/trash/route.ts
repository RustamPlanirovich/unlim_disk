import { NextResponse, type NextRequest } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { getTrash, restoreItems, listExpired, purgeByIds } from "@/lib/diskIndex/operations";
import { collectMessageIdsForItems } from "@/lib/diskIndex/db";
import { requireNamedGroupId, resolveGroupId } from "@/lib/groups/storage";
import { handleApiError } from "@/lib/api-error";
import { browsableDisksFor, requireAdmin } from "@/lib/auth/access";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    // Any disk, not just the active one: /api/delete soft-deletes on whichever
    // disk the item is on, and a file trashed on a secondary disk used to have
    // no screen it could be restored from.
    const groupId = resolveGroupId(new URL(req.url).searchParams.get('groupId'));
    if (groupId === null) return NextResponse.json({ error: "Unknown groupId" }, { status: 400 });

    const rows = await getTrash(groupId);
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

    const disks = browsableDisksFor(guard.profile, { includeBackup: true });
    return NextResponse.json({ items, groupId, disks });
  } catch (error) {
    return handleApiError(error, 'trash GET');
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { action, ids, groupId: requestedGroupId } = await req.json();
    const groupId = requireNamedGroupId(requestedGroupId);
    if (groupId === null) return NextResponse.json({ error: "groupId is required" }, { status: 400 });

    if (action === 'restore') {
      if (!ids || ids.length === 0) return NextResponse.json({ error: "Missing ids" }, { status: 400 });
      await restoreItems(groupId, ids);
      return NextResponse.json({ success: true });
    }

    if (action === 'purge') {
      const client = await getTelegramClient();

      // Which rows are going, resolved before anything is deleted — and only rows
      // that are actually in the trash. Ids from the request used to be purged
      // as given, so a stale page could hard-delete live files from Telegram.
      let targetIds: number[];
      if (ids && ids.length > 0) {
        const trashed = new Set((await getTrash(groupId)).map((row: any) => Number(row.id)));
        targetIds = (ids as unknown[]).map(Number).filter(id => trashed.has(id));
      } else {
        targetIds = await listExpired(groupId);
      }

      // A chunked file is one row and many messages, and the part ids live in
      // the row — so they have to be read while it still exists. Deleting by row
      // id alone removed the first chunk and abandoned the rest in the group,
      // where nothing accounted for them any more.
      const telegramIds = await collectMessageIdsForItems(groupId, targetIds);

      if (telegramIds.length > 0) {
        // channels.DeleteMessages only accepts channels and supergroups. A storage
        // group may be a plain chat, where it fails with "Cannot cast InputPeerChat
        // to any kind of InputChannel" — silently, wherever the call is wrapped in a
        // catch, leaving the files in Telegram while the index forgets them. The
        // high-level helper picks the right RPC for whichever kind the group is.
        await client.deleteMessages(groupId, telegramIds, { revoke: true });
        invalidateMessageCache();
      }

      // Rows last. The other order loses them on a failed delete and leaves the
      // messages with nothing pointing at them; this way the purge is retryable.
      await purgeByIds(groupId, targetIds);

      return NextResponse.json({ success: true, purged: targetIds.length, deletedMessages: telegramIds.length });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return handleApiError(error, 'trash POST');
  }
}
