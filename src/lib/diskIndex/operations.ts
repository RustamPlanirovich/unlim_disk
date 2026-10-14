import type { DiskIndexFileItem, DiskIndexFolderItem } from './types';
import { createLogger } from '@/lib/logger';
import { removeBookSearchIndexItems, syncBookSearchIndexForIds } from '@/lib/books/indexer';
import {
  addFolderRecord, deleteItems, moveItems as moveItemsDb, renameItem as renameItemDb, upsertItems,
  upsertItemsReleasingReservation,
  softDeleteItems, restoreItemsDb, getTrashedItems, purgeItemsByIds,
  getLiveChildCount, getLiveChildIds, getItemsByIds, listExpiredTrashIds,
} from './db';

export { getItemsByIds };
import { invalidateDiskIndexCache, queueIndexBackup } from './storage';

const logger = createLogger('disk-index-operations');

export async function addItem(
  groupId: string,
  item: DiskIndexFileItem,
  options: { skipBookSync?: boolean; releaseReservationId?: string } = {},
): Promise<void> {
  // A personal upload holds a quota reservation that has to disappear in the
  // same transaction as the row it turns into.
  if (options.releaseReservationId !== undefined) {
    await upsertItemsReleasingReservation(groupId, [item], options.releaseReservationId);
  } else {
    await upsertItems(groupId, [item]);
  }
  if (!options.skipBookSync) {
    syncBookSearchIndexBestEffort(groupId, [item.id]);
  }
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export async function addFolder(
  groupId: string,
  name: string,
  folderPath: string,
  id: number,
  date: number,
  owner?: string,
): Promise<void> {
  const item: DiskIndexFolderItem = {
    id, type: 'folder', name, path: folderPath, date,
    ...(owner !== undefined ? { owner } : {}),
  };
  await addFolderRecord(groupId, item);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export async function removeItems(groupId: string, ids: number[]): Promise<void> {
  await deleteItems(groupId, ids);
  removeBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export async function softRemoveItems(groupId: string, ids: number[]): Promise<void> {
  await softDeleteItems(groupId, ids, Date.now());
  removeBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export async function restoreItems(groupId: string, ids: number[]): Promise<void> {
  await restoreItemsDb(groupId, ids);
  syncBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export async function getTrash(groupId: string): Promise<any[]> {
  return getTrashedItems(groupId);
}

export async function listExpired(groupId: string): Promise<number[]> {
  return listExpiredTrashIds(groupId);
}


export async function purgeByIds(groupId: string, ids: number[]): Promise<void> {
  await purgeItemsByIds(groupId, ids);
  if (ids.length > 0) {
    removeBookSearchIndexBestEffort(groupId, ids);
    invalidateDiskIndexCache(groupId);
    queueIndexBackup(groupId);
  }
}

export async function getFolderChildCount(groupId: string, folderPath: string): Promise<number> {
  return await getLiveChildCount(groupId, folderPath);
}

export async function getFolderChildIds(groupId: string, folderPath: string): Promise<number[]> {
  return await getLiveChildIds(groupId, folderPath);
}

export async function renameItem(groupId: string, id: number, newName: string): Promise<void> {
  await renameItemDb(groupId, id, newName);
  syncBookSearchIndexBestEffort(groupId, [id]);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export async function moveItems(groupId: string, ids: number[], newPath: string, newFilename: string): Promise<void> {
  await moveItemsDb(groupId, ids, newPath, newFilename);
  syncBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

// Best effort, and deliberately not awaited: the search index trails the disk
// index and catches up on its own. Both are async, so the failure has to be
// caught on the promise — a try/catch around the call never saw it, and every
// failure surfaced as an unhandled rejection instead.
function syncBookSearchIndexBestEffort(groupId: string, ids: number[]): void {
  syncBookSearchIndexForIds(groupId, ids).catch((error: unknown) => {
    logger.warn('Book search index sync failed', { groupId, ids, message: error instanceof Error ? error.message : String(error) });
  });
}

function removeBookSearchIndexBestEffort(groupId: string, ids: number[]): void {
  removeBookSearchIndexItems(groupId, ids).catch((error: unknown) => {
    logger.warn('Book search index removal failed', { groupId, ids, message: error instanceof Error ? error.message : String(error) });
  });
}
