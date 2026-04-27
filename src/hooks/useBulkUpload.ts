'use client';

import { useState, useCallback } from 'react';
import { useUploadPolling } from './useUploadPolling';

export interface FileItem {
  id: string;
  file: File;
  status: 'pending' | 'uploading' | 'completed' | 'failed' | 'paused' | 'deferred';
  progress?: number;
  error?: string;
}

export interface UploadStats {
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  total: number;
}

interface UseBulkUploadOptions {
  currentPath: string;
  isOpen: boolean;
  onUploadComplete: () => void;
}

export function useBulkUpload({ currentPath, isOpen, onUploadComplete }: UseBulkUploadOptions) {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [stats, setStats] = useState<UploadStats | null>(null);
  const [skippedFiles, setSkippedFiles] = useState<string[]>([]);

  const handleComplete = useCallback(() => {
    setIsUploading(false);
    onUploadComplete();
  }, [onUploadComplete]);

  const handleStatsUpdate = useCallback((s: UploadStats) => setStats(s), []);
  const handleWorkerUpdate = useCallback((paused: boolean, offline: boolean) => {
    setIsPaused(paused);
    setIsOffline(offline);
  }, []);
  const handleFilesUpdate = useCallback((items: { filename: string; status: string; errorMessage?: string }[]) => {
    setFiles(prev => prev.map(f => {
      const item = items.find(bi => bi.filename === f.file.name);
      if (!item) return f;
      let status: FileItem['status'] = f.status;
      if (item.status === 'processing') status = 'uploading';
      else if (item.status === 'paused') status = 'paused';
      else if (item.status === 'deferred') status = 'deferred';
      else status = item.status as FileItem['status'];
      return item.errorMessage === undefined ? { ...f, status } : { ...f, status, error: item.errorMessage };
    }));
  }, []);

  useUploadPolling({
    isUploading,
    batchId,
    onUploadComplete: handleComplete,
    onStatsUpdate: handleStatsUpdate,
    onWorkerUpdate: handleWorkerUpdate,
    onFilesUpdate: handleFilesUpdate,
  });

  const addFiles = useCallback(async (newFiles: File[]) => {
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(currentPath)}`);
      const data = await res.json();
      const existingNames = new Set<string>(
        (data.items || []).filter((i: any) => i.type === 'file').map((i: any) => i.filename as string)
      );
      const skipped: string[] = [];
      const toAdd: File[] = [];
      for (const file of newFiles) {
        if (existingNames.has(file.name)) skipped.push(file.name);
        else toAdd.push(file);
      }
      if (skipped.length > 0) setSkippedFiles(prev => [...prev, ...skipped]);
      if (toAdd.length === 0) return;
      setFiles(prev => [...prev, ...toAdd.map(file => ({ id: crypto.randomUUID(), file, status: 'pending' as const }))]);
    } catch {
      setFiles(prev => [...prev, ...newFiles.map(file => ({ id: crypto.randomUUID(), file, status: 'pending' as const }))]);
    }
  }, [currentPath]);

  const removeFile = useCallback((id: string) => {
    setFiles(prev => prev.filter(f => f.id !== id));
  }, []);

  const startUpload = useCallback(async () => {
    if (files.length === 0) return;
    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append('path', currentPath);
      files.forEach((fi, i) => formData.append(`file${i}`, fi.file));
      const res = await fetch('/api/bulk-upload', { method: 'POST', body: formData });
      if (!res.ok) throw new Error('Upload failed');
      const data = await res.json();
      setBatchId(data.batchId);
    } catch (err: any) {
      alert('Failed to start upload: ' + err.message);
      setIsUploading(false);
    }
  }, [files, currentPath]);

  const retryFailed = useCallback(async () => {
    try {
      await fetch('/api/upload-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retry-failed' }),
      });
    } catch {}
  }, []);

  const pauseUpload = useCallback(async () => {
    try {
      await fetch('/api/upload-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause', batchId }),
      });
      setIsPaused(true);
    } catch {}
  }, [batchId]);

  const resumeUpload = useCallback(async () => {
    try {
      await fetch('/api/upload-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume', batchId }),
      });
      setIsPaused(false);
      setIsOffline(false);
    } catch {}
  }, [batchId]);

  const reset = useCallback(() => {
    setFiles([]);
    setSkippedFiles([]);
    setBatchId(null);
    setStats(null);
    setIsUploading(false);
    setIsPaused(false);
    setIsOffline(false);
  }, []);

  return {
    files, isDragging, setIsDragging, isUploading, isPaused, isOffline,
    stats, skippedFiles,
    addFiles, removeFile, startUpload, retryFailed, pauseUpload, resumeUpload,
    reset,
  };
}
