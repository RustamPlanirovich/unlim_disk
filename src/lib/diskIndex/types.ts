export interface DiskIndexFileItem {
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

export interface DiskIndexFolderItem {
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
