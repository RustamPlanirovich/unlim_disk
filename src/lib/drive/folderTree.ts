import type { DiskIndexFolderItem, DiskIndexItem } from '@/lib/diskIndex/types';
import { listSubtree, reRootFolder } from '@/lib/diskIndex/db';
import { invalidateDiskIndexCache, queueIndexBackup } from '@/lib/diskIndex/storage';
import { isInsidePath, isPersonalPath } from '@/lib/userspace/paths';
import { syncBookSearchIndexForIds } from '@/lib/books/indexer';
import { createLogger } from '@/lib/logger';
import { rewriteMessageMetadata } from './messageMetadata';

/**
 * Caption edits allowed for one folder move or rename. Every message under the
 * folder carries its path, so the cost grows with the subtree; past this the
 * request is refused rather than left running against Telegram's flood limits.
 * The same ceiling the personal move has always had.
 */
export const MAX_FOLDER_TREE_MESSAGES = 300;

const logger = createLogger('folder-tree');

/** Every message that carries an item's metadata — a chunked file has many. */
export function metadataMessageIds(items: DiskIndexItem[]): number[] {
  const ids = new Set<number>();
  for (const item of items) {
    if (item.type === 'file' && item.isChunked === true && (item.chunkIds?.length ?? 0) > 0) {
      for (const chunkId of item.chunkIds ?? []) ids.add(chunkId);
    } else {
      ids.add(item.id);
    }
  }
  // A folder synthesised by the index has no message behind it.
  return [...ids].filter(id => id > 0);
}

export function folderFullPath(folder: DiskIndexFolderItem): string {
  return folder.path === '/' ? `/${folder.name}` : `${folder.path}/${folder.name}`;
}

export type FolderRelocation =
  | { ok: true; movedRows: number; editedCaptions: number; frozenCaptions: number }
  | { ok: false; reason: 'into_itself' }
  | { ok: false; reason: 'personal_space' }
  | { ok: false; reason: 'too_many_messages'; messages: number; limit: number };

/**
 * Moves and/or renames a folder together with everything under it: the captions
 * first, then the index in one transaction.
 *
 * Captions that Telegram will no longer let anyone edit are skipped (see
 * rewriteMessageMetadata); the index is updated regardless, because it is what
 * the app reads and what the disk.db snapshot preserves.
 */
export async function relocateFolder(
  groupId: string,
  folder: DiskIndexFolderItem,
  newParentPath: string,
  newName: string,
  options: { owner?: string } = {},
): Promise<FolderRelocation> {
  const oldFullPath = folderFullPath(folder);
  const newFullPath = newParentPath === '/' ? `/${newName}` : `${newParentPath}/${newName}`;
  if (newFullPath === oldFullPath) {
    return { ok: true, movedRows: 0, editedCaptions: 0, frozenCaptions: 0 };
  }
  if (newParentPath === oldFullPath || isInsidePath(newParentPath, oldFullPath)) {
    return { ok: false, reason: 'into_itself' };
  }
  // From the shared drive, nothing moves into, out of or within personal space:
  // `/home/<name>` is how a home is found, and an unscoped move would carry
  // every account's rows along. Personal moves pass their owner and stay inside.
  if (options.owner === undefined && (isPersonalPath(oldFullPath) || isPersonalPath(newFullPath))) {
    return { ok: false, reason: 'personal_space' };
  }

  const subtree = await listSubtree(groupId, folder.id, oldFullPath, options);
  const descendants = subtree.filter(item => item.id !== folder.id);

  // Grouped by destination, so a folder of a hundred files costs one edit per
  // file and not one lookup per file.
  const byNewPath = new Map<string, number[]>();
  for (const item of descendants) {
    const newPath = newFullPath + item.path.slice(oldFullPath.length);
    byNewPath.set(newPath, [...(byNewPath.get(newPath) ?? []), ...metadataMessageIds([item])]);
  }
  const folderMessages = metadataMessageIds([folder]);
  const messageCount = folderMessages.length + [...byNewPath.values()].reduce((sum, ids) => sum + ids.length, 0);
  if (messageCount > MAX_FOLDER_TREE_MESSAGES) {
    return { ok: false, reason: 'too_many_messages', messages: messageCount, limit: MAX_FOLDER_TREE_MESSAGES };
  }

  let editedCaptions = 0;
  let frozenCaptions = 0;
  const tally = (result: { edited: number; frozen: number }) => {
    editedCaptions += result.edited;
    frozenCaptions += result.frozen;
  };

  tally(await rewriteMessageMetadata(groupId, folderMessages, metadata => {
    metadata['path'] = newParentPath;
    metadata['name'] = newName;
  }));
  for (const [newPath, ids] of byNewPath) {
    tally(await rewriteMessageMetadata(groupId, ids, metadata => {
      metadata['path'] = newPath;
    }));
  }

  const movedRows = await reRootFolder(groupId, folder.id, oldFullPath, newParentPath, newName, options);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);

  // Book paths changed with the folder; the search index catches up on its own.
  const fileIds = descendants.filter(item => item.type === 'file').map(item => item.id);
  if (fileIds.length > 0) {
    syncBookSearchIndexForIds(groupId, fileIds).catch((error: unknown) => {
      logger.warn('Book search index sync failed after a folder move', {
        groupId, message: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return { ok: true, movedRows, editedCaptions, frozenCaptions };
}
