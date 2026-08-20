import { NextResponse, type NextRequest } from 'next/server';
import {
  collectMessageIdsForItems,
  getOwnedTrashedItems,
  purgeOwnedItemsByIds,
  restoreOwnedItems,
} from '@/lib/diskIndex/db';
import { invalidateDiskIndexCache } from '@/lib/diskIndex/storage';
import { removeBookSearchIndexItems } from '@/lib/books/indexer';
import { getTelegramClient } from '@/lib/telegram/client';
import { invalidateMessageCache } from '@/lib/telegram/messageCache';
import { handleApiError } from '@/lib/api-error';
import { resolvePersonalScope } from '@/lib/userspace/guard';
import { getQuotaSnapshot } from '@/lib/userspace/quota';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const DELETE_BATCH_SIZE = 100;

function parseIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(Number).filter(id => Number.isInteger(id)))];
}

/** The caller's own trash, with how long each entry has left. */
export async function GET(req: NextRequest) {
  try {
    const resolved = await resolvePersonalScope(req);
    if (!resolved.ok) return resolved.response;
    const { scope } = resolved;

    const rows = await getOwnedTrashedItems(scope.groupId, scope.owner);
    const now = Date.now();
    const items = rows.map(item => {
      const deletedAt = item.deletedAt;
      return {
        id: item.id,
        type: item.type,
        name: item.type === 'folder' ? item.name : item.filename,
        path: item.path,
        size: item.type === 'file' ? item.size : 0,
        deletedAt,
        daysLeft: Math.max(0, Math.ceil((deletedAt + THIRTY_DAYS_MS - now) / (24 * 60 * 60 * 1000))),
      };
    });

    const quota = await getQuotaSnapshot(scope.owner);
    return NextResponse.json({
      items,
      // Shown next to the trash on purpose: these bytes are the difference
      // between what the user thinks they freed and what they actually freed.
      trashBytes: quota.trashBytes,
      availableBytes: quota.availableBytes,
    });
  } catch (error) {
    return handleApiError(error, 'my/trash GET');
  }
}

export async function POST(req: NextRequest) {
  try {
    const resolved = await resolvePersonalScope(req);
    if (!resolved.ok) return resolved.response;
    const { scope } = resolved;

    const body = await req.json() as { action?: unknown; ids?: unknown };
    const action = typeof body.action === 'string' ? body.action : '';
    const requestedIds = parseIds(body.ids);

    if (requestedIds.length === 0) {
      return NextResponse.json({ error: 'ids required' }, { status: 400 });
    }

    if (action === 'restore') {
      const restored = await restoreOwnedItems(scope.groupId, requestedIds, scope.owner);
      invalidateDiskIndexCache(scope.groupId);
      return NextResponse.json({ success: true, restored: restored.length });
    }

    if (action === 'purge') {
      // The ids are resolved against ownership *and* against being in the trash
      // before anything is deleted. This endpoint destroys data in Telegram, so
      // an id from the request body is never more than a candidate.
      const owned = await getOwnedTrashedItems(scope.groupId, scope.owner);
      const ownedIds = new Set(owned.map(item => item.id));
      const targets = requestedIds.filter(id => ownedIds.has(id));
      if (targets.length !== requestedIds.length) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }

      // A chunked file is one row and many messages; deleting the row's id alone
      // would abandon the rest in the group.
      const messageIds = await collectMessageIdsForItems(scope.groupId, targets);

      // Telegram first, rows second. The other order loses the rows on a failed
      // delete and leaves the messages behind with nothing pointing at them —
      // capacity spent that no longer appears in anyone's usage. This way a
      // failure is retryable, and re-deleting an already-deleted message is a
      // no-op.
      if (messageIds.length > 0) {
        const client = await getTelegramClient();
        for (let i = 0; i < messageIds.length; i += DELETE_BATCH_SIZE) {
          await client.deleteMessages(scope.groupId, messageIds.slice(i, i + DELETE_BATCH_SIZE), { revoke: true });
        }
        invalidateMessageCache();
      }

      const purged = await purgeOwnedItemsByIds(scope.groupId, targets, scope.owner);
      // Personal files are kept out of the library, so there should be nothing
      // to remove here — done anyway, because a file that was shared before it
      // was owned would otherwise leave a search document behind.
      await removeBookSearchIndexItems(scope.groupId, purged).catch(() => {});
      invalidateDiskIndexCache(scope.groupId);

      const quota = await getQuotaSnapshot(scope.owner);
      return NextResponse.json({
        success: true,
        purged: purged.length,
        deletedMessages: messageIds.length,
        availableBytes: quota.availableBytes,
      });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return handleApiError(error, 'my/trash POST');
  }
}
