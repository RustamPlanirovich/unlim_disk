'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { useUpload } from '@/contexts/UploadContext';

interface UseBookUploadOptions {
  onUploadComplete: () => void;
}

export function useBookUpload({ onUploadComplete }: UseBookUploadOptions) {
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  const { enqueueFiles, registerRefresh, setCurrentPath } = useUpload();

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setCurrentPath('/');
    await enqueueFiles(Array.from(files), '/');
    e.target.value = '';
  }, [enqueueFiles, setCurrentPath]);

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
  }, [handleDragEnter, handleDragOver, handleDragLeave, handleDrop, onUploadComplete, registerRefresh, setCurrentPath]);

  return { isDragging, setIsDragging, handleFileUpload };
}
