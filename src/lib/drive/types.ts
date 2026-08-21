export interface DriveItem {
  id: number;
  /**
   * Which disk the item is on, when the list it came from spans more than one.
   *
   * Absent means "the caller's default disk", which is what every list meant
   * before there was a second one. Present, it has to travel with the item into
   * every request about it: ids are message ids, unique per disk only.
   */
  groupId?: string;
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
  // The disk goes into the URL whenever the item knows it. Without it /api/stream
  // falls back to the caller's default disk, which is right for a single-disk
  // list and silently wrong for a book on a secondary one.
  const groupParam = item.groupId ? `&groupId=${encodeURIComponent(item.groupId)}` : '';
  if (item.isChunked && item.chunkIds?.length) {
    // Use fileId instead of listing all chunk IDs in the URL — scales to 500+ chunks
    return `/api/stream?fileId=${item.id}${downloadParam}${groupParam}`;
  }
  return `/api/stream?id=${item.id}${downloadParam}${groupParam}`;
};
