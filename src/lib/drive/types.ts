export interface DriveItem {
  id: number;
  type: 'file' | 'folder';
  filename?: string;
  name?: string;
  size?: number;
  date: number;
  mimeType?: string;
  path: string;
  description?: string;
  author?: string;
  year?: string;
  coverUrl?: string;
  tags?: string[];
  isBroken?: boolean;
  isChunked?: boolean;
  chunkIds?: number[];
  fileCount?: number;
  folderSize?: number;
}

export interface BulkMoveContext {
  type: 'bulk';
  ids: number[];
}

export type MoveContext = DriveItem | BulkMoveContext;

export type FileSystemEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
};

export type FileSystemFileEntry = FileSystemEntry & {
  isFile: true;
  isDirectory: false;
  file: (successCallback: (file: File) => void, errorCallback?: (err: unknown) => void) => void;
};

export type FileSystemDirectoryEntry = FileSystemEntry & {
  isFile: false;
  isDirectory: true;
  createReader: () => {
    readEntries: (callback: (entries: FileSystemEntryWithChildren[]) => void) => void;
  };
};

export type FileSystemEntryWithChildren = FileSystemFileEntry | FileSystemDirectoryEntry;

export const isFileSystemFileEntry = (
  entry: FileSystemEntryWithChildren
): entry is FileSystemFileEntry => entry.isFile;

export const isBulkMoveContext = (context: MoveContext | null): context is BulkMoveContext => {
  return context?.type === 'bulk';
};

export const getItemIds = (item: DriveItem) =>
  item.isChunked && item.chunkIds ? item.chunkIds : [item.id];

export const getItemStreamUrl = (item: DriveItem, download = false) => {
  const filename = encodeURIComponent(item.filename || 'download');
  const downloadParam = download ? `&download=true&filename=${filename}` : '';
  if (item.isChunked && item.chunkIds?.length) {
    // Use fileId instead of listing all chunk IDs in the URL — scales to 500+ chunks
    return `/api/stream?fileId=${item.id}${downloadParam}`;
  }
  return `/api/stream?id=${item.id}${downloadParam}`;
};
