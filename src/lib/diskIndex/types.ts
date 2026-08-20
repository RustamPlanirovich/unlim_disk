/**
 * The owner of a personal item.
 *
 * Absent means the shared space — everything that existed before personal
 * storage, and everything the admin uploads outside a user's home. Present
 * means the item is visible only to that user and to the admin, and its size
 * counts against that user's quota. It is authoritative rather than the item's
 * path, because a move or a rename must not be able to change who owns a file.
 */
export interface DiskIndexOwned {
  owner?: string;
}

export interface DiskIndexFileItem extends DiskIndexOwned {
  id: number;
  type: 'file';
  filename: string;
  size: number;
  mimeType: string;
  date: number;
  path: string;
  description?: string;
  author?: string;
  year?: string;
  coverUrl?: string;
  category?: string;
  tags?: string[];
  isBroken?: boolean;
  isChunked?: boolean;
  chunkIds?: number[];
  sourceGroupId?: string;
  sourceMessageId?: number;
}

export interface DiskIndexFolderItem extends DiskIndexOwned {
  id: number;
  type: 'folder';
  name: string;
  path: string;
  date: number;
}

export type DiskIndexItem = DiskIndexFileItem | DiskIndexFolderItem;

export interface DiskIndex {
  version: number;
  updatedAt: number;
  indexMessageId: number;
  staleIndexIds?: number[];
  // keys are directory paths e.g. "/" or "/Books"
  items: Record<string, DiskIndexItem[]>;
}

export interface DiskIndexMeta {
  indexMessageId: number;
}
