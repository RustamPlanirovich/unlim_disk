'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { useUpload } from '@/contexts/UploadContext';

interface UseBookUploadOptions {
  onUploadComplete: () => void;
  /** A plain user cannot upload — /api/upload is admin-only — so drag-and-drop stays off too. */
  disabled: boolean;
  /**
   * The disk the library is showing, or undefined for "all disks" — then the
   * server's default. Uploads used to inherit whichever disk the drive page
   * had last queued for.
   */
  groupId?: string | undefined;
}

export function useBookUpload({ onUploadComplete, disabled, groupId }: UseBookUploadOptions) {
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  const { enqueueFiles, registerRefresh, setCurrentPath } = useUpload();

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (disabled) return;
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setCurrentPath('/');
    await enqueueFiles(Array.from(files), '/', groupId);
    e.target.value = '';
  }, [disabled, enqueueFiles, groupId, setCurrentPath]);

  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    dragCounterRef.current++;
    if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) setIsDragging(true);
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => { e.preventDefault(); e.stopPropagation(); }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) setIsDragging(false);
  }, []);

  const handleDrop = useCallback(async (e: DragEvent) => {
    e.preventDefault(); e.stopPropagation();
    setIsDragging(false);
    dragCounterRef.current = 0;
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    const syntheticEvent = { target: { files } } as unknown as React.ChangeEvent<HTMLInputElement>;
    await handleFileUpload(syntheticEvent);
  }, [handleFileUpload]);

  useEffect(() => {
    setCurrentPath('/');
    const unregisterRefresh = registerRefresh((path) => {
      if (path === '/') onUploadComplete();
    });
    if (disabled) return unregisterRefresh;
    document.addEventListener('dragenter', handleDragEnter);
    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragleave', handleDragLeave);
    document.addEventListener('drop', handleDrop);
    return () => {
      unregisterRefresh();
      document.removeEventListener('dragenter', handleDragEnter);
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragleave', handleDragLeave);
      document.removeEventListener('drop', handleDrop);
    };
  }, [disabled, handleDragEnter, handleDragOver, handleDragLeave, handleDrop, onUploadComplete, registerRefresh, setCurrentPath]);

  return { isDragging, setIsDragging, handleFileUpload };
}
