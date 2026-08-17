import type { DiskIndexFileItem, DiskIndexFolderItem } from './types';
import { createLogger } from '@/lib/logger';
import { removeBookSearchIndexItems, syncBookSearchIndexForIds } from '@/lib/books/indexer';
import {
  addFolderRecord, deleteItems, moveItems as moveItemsDb, renameItem as renameItemDb, upsertItems,
  softDeleteItems, restoreItemsDb, getTrashedItems, purgeExpiredItems, purgeItemsByIds,
  getLiveChildCount, getLiveChildIds, getItemsByIds,
} from './db';

export { getItemsByIds };
import { invalidateDiskIndexCache, queueIndexBackup } from './storage';

const logger = createLogger('disk-index-operations');

export function addItem(groupId: string, item: DiskIndexFileItem, options: { skipBookSync?: boolean } = {}): void {
  upsertItems(groupId, [item]);
  if (!options.skipBookSync) {
    syncBookSearchIndexBestEffort(groupId, [item.id]);
  }
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export function addFolder(groupId: string, name: string, folderPath: string, id: number, date: number): void {
  const item: DiskIndexFolderItem = { id, type: 'folder', name, path: folderPath, date };
  addFolderRecord(groupId, item);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export function removeItems(groupId: string, ids: number[]): void {
  deleteItems(groupId, ids);
  removeBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export function softRemoveItems(groupId: string, ids: number[]): void {
  softDeleteItems(groupId, ids, Date.now());
  removeBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export function restoreItems(groupId: string, ids: number[]): void {
  restoreItemsDb(groupId, ids);
  syncBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export function getTrash(groupId: string) {
  return getTrashedItems(groupId);
}

export function purgeExpired(groupId: string): number[] {
  const ids = purgeExpiredItems(groupId);
  if (ids.length > 0) {
    removeBookSearchIndexBestEffort(groupId, ids);
    invalidateDiskIndexCache(groupId);
    queueIndexBackup(groupId);
  }
  return ids;
}

export function purgeByIds(groupId: string, ids: number[]): void {
  purgeItemsByIds(groupId, ids);
  if (ids.length > 0) {
    removeBookSearchIndexBestEffort(groupId, ids);
    invalidateDiskIndexCache(groupId);
    queueIndexBackup(groupId);
  }
}

export function getFolderChildCount(groupId: string, folderPath: string): number {
  return getLiveChildCount(groupId, folderPath);
}

export function getFolderChildIds(groupId: string, folderPath: string): number[] {
  return getLiveChildIds(groupId, folderPath);
}

export function renameItem(groupId: string, id: number, newName: string): void {
  renameItemDb(groupId, id, newName);
  syncBookSearchIndexBestEffort(groupId, [id]);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

export function moveItems(groupId: string, ids: number[], newPath: string, newFilename: string): void {
  moveItemsDb(groupId, ids, newPath, newFilename);
  syncBookSearchIndexBestEffort(groupId, ids);
  invalidateDiskIndexCache(groupId);
  queueIndexBackup(groupId);
}

function syncBookSearchIndexBestEffort(groupId: string, ids: number[]): void {
  try {
    syncBookSearchIndexForIds(groupId, ids);
  } catch (error) {
    logger.warn('Book search index sync failed', { groupId, ids, message: error instanceof Error ? error.message : String(error) });
  }
}

function removeBookSearchIndexBestEffort(groupId: string, ids: number[]): void {
  try {
    removeBookSearchIndexItems(groupId, ids);
  } catch (error) {
    logger.warn('Book search index removal failed', { groupId, ids, message: error instanceof Error ? error.message : String(error) });
  }
}
