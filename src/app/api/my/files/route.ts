import { NextResponse, type NextRequest } from 'next/server';
import {
  countFolderItems,
  getFolderStats,
  getOwnedItemsByIds,
  listAllPaths,
  listFolderItems,
  listOwnedSubtree,
  moveItemsToPath,
  moveOwnedSubtree,
} from '@/lib/diskIndex/db';
import { getFolderChildCount, renameItem, softRemoveItems } from '@/lib/diskIndex/operations';
import { validateFilename, validateFolderName, ValidationError } from '@/lib/core/validation';
import { handleApiError } from '@/lib/api-error';
import { resolvePersonalPath, resolvePersonalScope, type PersonalScope } from '@/lib/userspace/guard';
import { isInsidePath } from '@/lib/userspace/paths';
import { getQuotaSnapshot } from '@/lib/userspace/quota';
import { rewriteMessageMetadata } from '@/lib/drive/messageMetadata';
import { createFolder, folderExistsMessage } from '@/lib/drive/createFolder';
import { MAX_FOLDER_TREE_MESSAGES, folderFullPath, metadataMessageIds, relocateFolder } from '@/lib/drive/folderTree';
import type { DiskIndexItem } from '@/lib/diskIndex/types';

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;

/**
 * How many messages one move may rewrite.
 *
 * Moving a folder has to rewrite the caption of every message beneath it, one
 * Telegram edit each, because a rebuild reads the path back out of those
 * captions. That is bounded work but not free, and a few thousand edits in one
 * request would sit in flood-wait for minutes. Past this the move is refused
 * with the count, which is more useful than a request that appears to hang.
 */
const MAX_MOVE_MESSAGES = MAX_FOLDER_TREE_MESSAGES;

function itemFullPath(item: DiskIndexItem): string {
  const name = item.type === 'folder' ? item.name : item.filename;
  return item.path === '/' ? `/${name}` : `${item.path}/${name}`;
}

/**
 * Resolves ids to items the caller actually owns.
 *
 * Ids are Telegram message ids — small integers, trivially guessable — so the
 * only safe reading of an id in a request body is "a candidate". Anything the
 * caller does not own makes the whole request a 404 rather than being quietly
 * dropped from it: a partial success would tell them which of their guesses
 * exist.
 */
async function resolveOwnedItems(scope: PersonalScope, rawIds: unknown): Promise<DiskIndexItem[] | null> {
  const ids = Array.isArray(rawIds)
    ? rawIds.map(Number).filter(id => Number.isInteger(id))
    : [];
  if (ids.length === 0) return null;

  const items = await getOwnedItemsByIds(scope.groupId, ids, scope.owner);
  // An id that resolved to nothing is indistinguishable here from one that
  // resolved to somebody else's row, which is the intent.
  if (items.length !== new Set(ids).size) return null;
  return items;
}

export async function GET(req: NextRequest) {
  try {
    const resolved = await resolvePersonalScope(req);
    if (!resolved.ok) return resolved.response;
    const { scope } = resolved;

    const { searchParams } = new URL(req.url);
    const targetPath = resolvePersonalPath(scope, searchParams.get('path'));

    const limitParam = Number(searchParams.get('limit') ?? DEFAULT_PAGE_SIZE);
    const offsetParam = Number(searchParams.get('offset') ?? 0);
    const limit = Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(Math.floor(limitParam), MAX_PAGE_SIZE)
      : 0;
    const offset = Number.isFinite(offsetParam) && offsetParam > 0 ? Math.floor(offsetParam) : 0;

    // `ownedBy` rather than `viewerUsername`: this is the personal drive, so the
    // shared space is not part of the answer at all.
    const listScope = { ownedBy: scope.owner };
    const matchedCount = await countFolderItems(scope.groupId, targetPath, listScope);
    const pageItems = await listFolderItems(scope.groupId, targetPath, {
      ...listScope,
      ...(limit > 0 ? { limit } : {}),
      offset,
    });

    const folderStats = await getFolderStats(
      scope.groupId,
      pageItems.filter(item => item.type === 'folder').map(itemFullPath),
      listScope,
    );

    // The personal disk need not be the active one; the item says which it is,
    // so its stream link reaches the right file.
    const items = pageItems.map(item => {
      if (item.type !== 'folder') return { ...item, groupId: scope.groupId };
      const stats = folderStats.get(itemFullPath(item)) ?? { fileCount: 0, folderSize: 0 };
      return { ...item, groupId: scope.groupId, fileCount: stats.fileCount, folderSize: stats.folderSize };
    });

    const quota = await getQuotaSnapshot(scope.owner);

    return NextResponse.json({
      path: targetPath,
      homePath: scope.homePath,
      items,
      matchedCount,
      offset,
      limit,
      hasMore: offset + items.length < matchedCount,
      allPaths: [scope.homePath, ...await listAllPaths(scope.groupId, listScope)]
        .filter(candidate => candidate !== '/'),
      quota: {
        limitBytes: quota.limitBytes,
        usedBytes: quota.usedBytes,
        trashBytes: quota.trashBytes,
        reservedBytes: quota.reservedBytes,
        availableBytes: quota.availableBytes,
      },
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return handleApiError(error, 'my/files GET');
  }
}

export async function POST(req: NextRequest) {
  try {
    const resolved = await resolvePersonalScope(req);
    if (!resolved.ok) return resolved.response;
    const { scope } = resolved;

    const body = await req.json() as {
      action?: unknown;
      ids?: unknown;
      id?: unknown;
      name?: unknown;
      path?: unknown;
      force?: unknown;
    };
    const action = typeof body.action === 'string' ? body.action : '';

    if (action === 'createFolder') {
      const name = validateFolderName(String(body.name ?? ''));
      const parentPath = resolvePersonalPath(scope, body.path);

      // The owner goes into the message as well as the row (see createFolder).
      // The path is inside the caller's home, so a folder already in that
      // place is theirs and saying so leaks nothing.
      const created = await createFolder(scope.groupId, name, parentPath, scope.owner);
      if (!created.ok) {
        return NextResponse.json({ error: folderExistsMessage(name), code: 'FOLDER_EXISTS' }, { status: 409 });
      }

      return NextResponse.json({ success: true, folder: { name, path: parentPath, id: created.messageId } });
    }

    if (action === 'delete') {
      const items = await resolveOwnedItems(scope, body.ids ?? [body.id]);
      if (!items) return NextResponse.json({ error: 'Not found' }, { status: 404 });

      // Same guard as the shared drive: a folder with anything in it is only
      // removed when the client says it meant to.
      if (body.force !== true) {
        let childCount = 0;
        for (const item of items.filter(candidate => candidate.type === 'folder')) {
          childCount += await getFolderChildCount(scope.groupId, itemFullPath(item));
        }
        if (childCount > 0) {
          return NextResponse.json({ error: 'folder_not_empty', childCount }, { status: 400 });
        }
      }

      // A folder goes with its contents, as on the shared drive. Trashing only
      // the folder row left the files inside live, still counted against the
      // quota, and reachable from nowhere.
      const ids = new Set(items.map(item => item.id));
      for (const folder of items) {
        if (folder.type !== 'folder') continue;
        for (const descendant of await listOwnedSubtree(scope.groupId, scope.owner, folderFullPath(folder))) {
          ids.add(descendant.id);
        }
      }

      // Soft delete only. The bytes stay charged against the quota until the
      // trash is purged, because they are still in Telegram until then.
      await softRemoveItems(scope.groupId, [...ids]);
      return NextResponse.json({ success: true, deleted: ids.size });
    }

    if (action === 'rename') {
      const items = await resolveOwnedItems(scope, body.ids ?? [body.id]);
      if (!items || items.length !== 1) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      const item = items[0]!;
      const name = item.type === 'folder'
        ? validateFolderName(String(body.name ?? ''))
        : validateFilename(String(body.name ?? ''));

      // A folder's contents carry its name in their own paths; renaming the row
      // alone left them under the old one.
      if (item.type === 'folder') {
        // The home folder's name is the account name; it is not the user's to change.
        if (folderFullPath(item) === scope.homePath) {
          return NextResponse.json({ error: 'The home folder cannot be renamed' }, { status: 400 });
        }
        const relocation = await relocateFolder(scope.groupId, item, item.path, name, { owner: scope.owner });
        if (!relocation.ok) {
          return relocation.reason === 'too_many_messages'
            ? NextResponse.json(
                { error: 'too_many_messages', messages: relocation.messages, limit: relocation.limit },
                { status: 400 },
              )
            : NextResponse.json({ error: 'Cannot move a folder into itself' }, { status: 400 });
        }
        return NextResponse.json({ success: true, name });
      }

      await rewriteMessageMetadata(scope.groupId, metadataMessageIds([item]), metadata => {
        // A chunk message names the whole file in `originalFilename`; its own
        // `filename` belongs to the part. Writing the wrong one leaves the file
        // renamed in the index and not in the messages it was rebuilt from.
        if (metadata['uploadId'] !== undefined) metadata['originalFilename'] = name;
        else metadata['filename'] = name;
      });
      await renameItem(scope.groupId, item.id, name);

      return NextResponse.json({ success: true, name });
    }

    if (action === 'move') {
      const items = await resolveOwnedItems(scope, body.ids ?? [body.id]);
      if (!items) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      const targetPath = resolvePersonalPath(scope, body.path);

      const folders = items.filter(item => item.type === 'folder');
      const files = items.filter(item => item.type === 'file');

      // A folder cannot be moved into itself or into its own subtree: the rows
      // would get a path built from the path they are being moved out of, and the
      // whole branch would become unreachable.
      for (const folder of folders) {
        const folderPath = itemFullPath(folder);
        if (targetPath === folderPath || isInsidePath(targetPath, folderPath)) {
          return NextResponse.json(
            { error: 'Cannot move a folder into itself' },
            { status: 400 },
          );
        }
      }

      // Collected before anything moves: the caption of every message under the
      // folder carries the path it currently sits at, and each one needs the path
      // it will sit at instead. Grouped by destination so that a folder holding a
      // hundred files costs one edit per file and not one lookup per file.
      const captionGroups = new Map<string, number[]>();
      let messageCount = 0;

      for (const folder of folders) {
        const folderPath = itemFullPath(folder);
        const newFolderPath = targetPath === '/' ? `/${folder.name}` : `${targetPath}/${folder.name}`;
        const subtree = await listOwnedSubtree(scope.groupId, scope.owner, folderPath);

        for (const item of subtree) {
          // The folder row itself sits at its parent's path; everything else has
          // the old subtree path as a prefix.
          const newPath = item.id === folder.id
            ? targetPath
            : newFolderPath + item.path.slice(folderPath.length);
          const ids = metadataMessageIds([item]);
          messageCount += ids.length;
          captionGroups.set(newPath, [...(captionGroups.get(newPath) ?? []), ...ids]);
        }
      }

      if (files.length > 0) {
        const ids = metadataMessageIds(files);
        messageCount += ids.length;
        captionGroups.set(targetPath, [...(captionGroups.get(targetPath) ?? []), ...ids]);
      }

      if (messageCount > MAX_MOVE_MESSAGES) {
        return NextResponse.json(
          { error: 'too_many_messages', messages: messageCount, limit: MAX_MOVE_MESSAGES },
          { status: 400 },
        );
      }

      for (const [newPath, ids] of captionGroups) {
        await rewriteMessageMetadata(scope.groupId, ids, metadata => {
          metadata['path'] = newPath;
        });
      }

      for (const folder of folders) {
        await moveOwnedSubtree(scope.groupId, scope.owner, itemFullPath(folder), targetPath);
      }
      if (files.length > 0) {
        // Each item keeps its own name — `moveItems` would write one name onto all
        // of them.
        await moveItemsToPath(scope.groupId, files.map(item => item.id), targetPath);
      }

      return NextResponse.json({
        success: true,
        moved: items.length,
        rewrittenMessages: messageCount,
        path: targetPath,
      });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return handleApiError(error, 'my/files POST');
  }
}
