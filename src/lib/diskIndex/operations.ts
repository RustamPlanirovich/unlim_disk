import type { DiskIndex, DiskIndexItem, DiskIndexFileItem, DiskIndexFolderItem } from './types';

export function addItem(index: DiskIndex, item: DiskIndexItem): void {
  const bucket = item.path;
  if (!index.items[bucket]) index.items[bucket] = [];
  index.items[bucket].push(item);
}

export function addFolder(index: DiskIndex, name: string, folderPath: string, id: number, date: number): void {
  const item: DiskIndexFolderItem = { id, type: 'folder', name, path: folderPath, date };
  addItem(index, item);
}

export function removeItems(index: DiskIndex, ids: number[]): void {
  const idSet = new Set(ids);
  for (const bucket of Object.keys(index.items)) {
    index.items[bucket] = index.items[bucket].filter(item => {
      if (idSet.has(item.id)) return false;
      // Also remove chunked files whose chunkIds overlap
      if (item.type === 'file' && item.isChunked && item.chunkIds) {
        if (item.chunkIds.some(cid => idSet.has(cid))) return false;
      }
      return true;
    });
  }
}

export function renameItem(index: DiskIndex, id: number, newName: string): void {
  for (const bucket of Object.keys(index.items)) {
    for (const item of index.items[bucket]) {
      if (item.id === id) {
        if (item.type === 'file') item.filename = newName;
        else item.name = newName;
        return;
      }
    }
  }
}

export function moveItems(index: DiskIndex, ids: number[], newPath: string, newFilename: string): void {
  const idSet = new Set(ids);
  const toMove: DiskIndexItem[] = [];

  for (const bucket of Object.keys(index.items)) {
    const kept: DiskIndexItem[] = [];
    for (const item of index.items[bucket]) {
      const matches = idSet.has(item.id) ||
        (item.type === 'file' && item.isChunked && item.chunkIds?.some(cid => idSet.has(cid)));
      if (matches) {
        toMove.push(item);
      } else {
        kept.push(item);
      }
    }
    index.items[bucket] = kept;
  }

  if (!index.items[newPath]) index.items[newPath] = [];
  for (const item of toMove) {
    item.path = newPath;
    if (item.type === 'file') item.filename = newFilename;
    index.items[newPath].push(item);
  }
}
