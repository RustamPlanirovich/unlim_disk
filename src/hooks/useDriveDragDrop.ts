'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import type {
  FileSystemEntryWithChildren,
  FileSystemDirectoryEntry,
  DriveItem,
} from '@/lib/drive/types';
import { isFileSystemFileEntry } from '@/lib/drive/types';

interface UseDriveDragDropOptions {
  onFiles: (files: File[]) => void;
  itemsRef: React.MutableRefObject<DriveItem[]>;
  disabled?: boolean;
}

const INTERNAL_MOVE_DRAG_TYPE = 'application/x-unlimidrive-items';

function isExternalFileDrag(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types);
  return types.includes('Files') && !types.includes(INTERNAL_MOVE_DRAG_TYPE);
}

export function useDriveDragDrop({ onFiles, itemsRef, disabled }: UseDriveDragDropOptions) {
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);

  const handleDragEnter = useCallback((e: DragEvent) => {
    if (disabled) return;
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragCounterRef.current++;
    if (dragCounterRef.current === 1 && e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  }, [disabled]);

  const handleDragOver = useCallback((e: DragEvent) => {
    if (disabled) return;
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
  }, [disabled]);

  const handleDragLeave = useCallback((e: DragEvent) => {
    if (disabled) return;
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragCounterRef.current--;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  }, [disabled]);

  const handleDrop = useCallback(async (e: DragEvent) => {
    if (disabled) return;
    if (!isExternalFileDrag(e.dataTransfer)) {
      setIsDragging(false);
      dragCounterRef.current = 0;
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    dragCounterRef.current = 0;

    const dataTransferItems = e.dataTransfer?.items;
    if (!dataTransferItems || dataTransferItems.length === 0) return;

    const entries: FileSystemEntryWithChildren[] = [];
    for (let i = 0; i < dataTransferItems.length; i++) {
      const dataTransferItem = dataTransferItems[i];
      const entry = dataTransferItem?.webkitGetAsEntry?.() as FileSystemEntryWithChildren | null;
      if (entry) entries.push(entry);
    }
    if (entries.length === 0) return;

    type DirReader = ReturnType<FileSystemDirectoryEntry['createReader']>;
    const readAllEntries = (reader: DirReader): Promise<FileSystemEntryWithChildren[]> =>
      new Promise((resolve) => {
        const all: FileSystemEntryWithChildren[] = [];
        const readBatch = () => {
          reader.readEntries((batch) => {
            if (batch.length === 0) resolve(all);
            else { all.push(...batch); readBatch(); }
          });
        };
        readBatch();
      });

    const traverseFileTree = async (item: FileSystemEntryWithChildren, path = ''): Promise<File[]> => {
      if (isFileSystemFileEntry(item)) {
        return new Promise((resolve, reject) => {
          item.file((file: File) => {
            resolve([new File([file], path + file.name, { type: file.type })]);
          }, reject);
        });
      } else {
        const dirReader = (item as FileSystemDirectoryEntry).createReader();
        const childEntries = await readAllEntries(dirReader);
        const childPath = path + item.name + '/';
        const nested = await Promise.all(childEntries.map(child => traverseFileTree(child, childPath)));
        return nested.flat();
      }
    };

    const firstEntry = entries[0];
    if (!firstEntry) return;

    if (firstEntry.isDirectory && entries.length === 1) {
      let folderName = firstEntry.name;
      const existingFolder = itemsRef.current.find(item =>
        item.type === 'folder' && item.name === folderName
      );
      if (existingFolder) {
        const newName = prompt(`Папка "${folderName}" уже существует. Введите новое имя:`, folderName);
        if (!newName) return;
        folderName = newName;
      }

      const traverseWithRename = async (item: FileSystemEntryWithChildren, path = ''): Promise<File[]> => {
        if (isFileSystemFileEntry(item)) {
          return new Promise((resolve, reject) => {
            item.file((file: File) => {
              resolve([new File([file], path + file.name, { type: file.type })]);
            }, reject);
          });
        } else {
          const dirReader = (item as FileSystemDirectoryEntry).createReader();
          const childEntries = await readAllEntries(dirReader);
          const isRoot = item === firstEntry;
          const childPath = isRoot ? folderName + '/' : path + item.name + '/';
          const nested = await Promise.all(childEntries.map(child => traverseWithRename(child, childPath)));
          return nested.flat();
        }
      };

      const allFiles = await traverseWithRename(firstEntry);
      if (allFiles.length === 0) return;
      onFiles(allFiles);
      return;
    }

    const nested = await Promise.all(entries.map(entry => traverseFileTree(entry, '')));
    const allFiles = nested.flat();
    if (allFiles.length === 0) return;
    onFiles(allFiles);
  }, [onFiles, itemsRef, disabled]);

  useEffect(() => {
    document.addEventListener('dragenter', handleDragEnter);
    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragleave', handleDragLeave);
    document.addEventListener('drop', handleDrop);
    return () => {
      document.removeEventListener('dragenter', handleDragEnter);
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragleave', handleDragLeave);
      document.removeEventListener('drop', handleDrop);
    };
  }, [handleDragEnter, handleDragOver, handleDragLeave, handleDrop]);

  return { isDragging, setIsDragging };
}
