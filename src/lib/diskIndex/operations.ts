import type { DiskIndexFileItem, DiskIndexFolderItem } from './types';
import { addFolderRecord, deleteItems, moveItems as moveItemsDb, renameItem as renameItemDb, upsertItems } from './db';
import { invalidateDiskIndexCache } from './storage';

export function addItem(groupId: string, item: DiskIndexFileItem): void {
  upsertItems(groupId, [item]);
  invalidateDiskIndexCache(groupId);
}

export function addFolder(groupId: string, name: string, folderPath: string, id: number, date: number): void {
  const item: DiskIndexFolderItem = { id, type: 'folder', name, path: folderPath, date };
  addFolderRecord(groupId, item);
  invalidateDiskIndexCache(groupId);
}

export function removeItems(groupId: string, ids: number[]): void {
  deleteItems(groupId, ids);
  invalidateDiskIndexCache(groupId);
}

export function renameItem(groupId: string, id: number, newName: string): void {
  renameItemDb(groupId, id, newName);
  invalidateDiskIndexCache(groupId);
}
export function moveItems(groupId: string, ids: number[], newPath: string, newFilename: string): void {
  moveItemsDb(groupId, ids, newPath, newFilename);
  invalidateDiskIndexCache(groupId);
}