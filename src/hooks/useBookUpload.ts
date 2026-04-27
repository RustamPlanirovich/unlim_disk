'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { uploadWithProgress } from '@/lib/http/uploadWithProgress';
import type { UploadProgressState } from '@/lib/books/types';

interface UseBookUploadOptions {
  onUploadComplete: () => void;
}

export function useBookUpload({ onUploadComplete }: UseBookUploadOptions) {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setUploading(true);

    const getDynamicDelay = (size: number) => Math.min(1500 + Math.floor((size / (1024 * 1024)) * 300), 5000);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file) continue;

      const fileStartTime = Date.now();
      setUploadProgress({ current: i + 1, total: files.length, filename: file.name });

      const formData = new FormData();
      formData.append('file', file);
      formData.append('path', '/');

      try {
        await uploadWithProgress('/api/upload', formData, (loaded, total) => {
          const elapsedSec = (Date.now() - fileStartTime) / 1000;
          const speedBps = elapsedSec > 0 ? loaded / elapsedSec : 0;
          setUploadProgress({
            current: i + 1, total: files.length, filename: file.name,
            progressPercent: Math.min(100, Math.max(0, (loaded / total) * 100)),
            loadedBytes: loaded, totalBytes: total,
            speedBps, timeRemainingSec: speedBps > 0 ? (total - loaded) / speedBps : 0,
          });
        });
        if (i < files.length - 1) await new Promise(res => setTimeout(res, getDynamicDelay(file.size)));
      } catch (err) {
        console.error(`Upload failed for ${file.name}`, err);
      }
    }

    setUploadProgress(null);
    setUploading(false);
    onUploadComplete();
  }, [onUploadComplete]);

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

  return { uploading, uploadProgress, isDragging, setIsDragging, handleFileUpload };
}
