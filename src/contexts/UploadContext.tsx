'use client';

import { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react';
import { uploadWithProgress } from '@/lib/http/uploadWithProgress';

export type UploadStatus = 'pending' | 'uploading' | 'completed' | 'failed';

export interface UploadQueueItem {
  id: string;
  file: File;
  targetPath: string;
  status: UploadStatus;
  progressPercent: number;
  loadedBytes: number;
  totalBytes: number;
  speedBps: number;
  timeRemainingSec: number;
  error?: string;
}

interface UploadContextValue {
  uploadQueue: UploadQueueItem[];
  uploadPanelHidden: boolean;
  uploadPanelMinimized: boolean;
  setUploadPanelMinimized: (v: boolean) => void;
  enqueueFiles: (files: File[], targetPath: string, groupId?: string) => Promise<void>;
  closeUploadPanel: () => void;
  clearCompletedUploads: () => void;
  // notify context when current path changes so it can refresh
  setCurrentPath: (path: string) => void;
  registerRefresh: (cb: (path: string) => void) => () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

export function useUpload() {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUpload must be used inside UploadProvider');
  return ctx;
}

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [uploadPanelHidden, setUploadPanelHidden] = useState(true);
  const [uploadPanelMinimized, setUploadPanelMinimized] = useState(false);

  const uploadQueueRef = useRef<UploadQueueItem[]>([]);
  const uploadWorkerRunningRef = useRef(false);
  const currentPathRef = useRef('/');
  const groupIdRef = useRef('');
  const foldersToRefreshRef = useRef<Set<string>>(new Set());
  const refreshCallbacksRef = useRef<Set<(path: string) => void>>(new Set());

  useEffect(() => { uploadQueueRef.current = uploadQueue; }, [uploadQueue]);

  const registerRefresh = useCallback((cb: (path: string) => void) => {
    refreshCallbacksRef.current.add(cb);
    return () => { refreshCallbacksRef.current.delete(cb); };
  }, []);

  const triggerRefresh = useCallback((path: string) => {
    refreshCallbacksRef.current.forEach(cb => cb(path));
  }, []);

  const setCurrentPath = useCallback((path: string) => {
    currentPathRef.current = path;
    if (foldersToRefreshRef.current.has(path)) {
      foldersToRefreshRef.current.delete(path);
      triggerRefresh(path);
    }
  }, [triggerRefresh]);

  const updateQueueItem = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    setUploadQueue(prev => prev.map(it => it.id === id ? { ...it, ...patch } : it));
  }, []);

  const getDynamicDelay = useCallback((size: number) => {
    const baseDelay = 1500;
    const sizeDelay = Math.floor((size / (1024 * 1024)) * 300);
    return Math.min(baseDelay + sizeDelay, 5000);
  }, []);

  const runUploadWorker = useCallback(async () => {
    if (uploadWorkerRunningRef.current) return;
    uploadWorkerRunningRef.current = true;

    const CHUNK_SIZE = 400 * 1024 * 1024;

    try {
      while (true) {
        const next = uploadQueueRef.current.find(it => it.status === 'pending');
        if (!next) break;

        updateQueueItem(next.id, { status: 'uploading', progressPercent: 0 });
        const { file, targetPath, id } = next;

        try {
          if (file.size > CHUNK_SIZE) {
            const uploadId = crypto.randomUUID();
            const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
            const fileStartTime = Date.now();
            let previousChunksLoaded = 0;

            for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
              const start = chunkIndex * CHUNK_SIZE;
              const end = Math.min(start + CHUNK_SIZE, file.size);
              const chunkBlob = file.slice(start, end);

              const formData = new FormData();
              formData.append('file', new File([chunkBlob], `${file.name}.part${chunkIndex}`));
              formData.append('path', targetPath);
              if (groupIdRef.current) formData.append('groupId', groupIdRef.current);
              formData.append('chunkMetadata', JSON.stringify({
                filename: file.name, path: targetPath, uploadId,
                chunkIndex, totalChunks, originalSize: file.size,
                mimeType: file.type || 'application/octet-stream',
              }));

              await uploadWithProgress('/api/upload', formData, (loaded) => {
                const overallLoaded = previousChunksLoaded + loaded;
                const elapsedSec = (Date.now() - fileStartTime) / 1000;
                const speedBps = elapsedSec > 0 ? overallLoaded / elapsedSec : 0;
                updateQueueItem(id, {
                  progressPercent: Math.min(100, (overallLoaded / file.size) * 100),
                  loadedBytes: overallLoaded,
                  totalBytes: file.size,
                  speedBps,
                  timeRemainingSec: speedBps > 0 ? (file.size - overallLoaded) / speedBps : 0,
                });
              });

              previousChunksLoaded += chunkBlob.size;
              if (chunkIndex < totalChunks - 1) {
                await new Promise(res => setTimeout(res, getDynamicDelay(chunkBlob.size)));
              }
            }
          } else {
            const fileStartTime = Date.now();
            const formData = new FormData();
            formData.append('file', file);
            formData.append('path', targetPath);
            if (groupIdRef.current) formData.append('groupId', groupIdRef.current);

            await uploadWithProgress('/api/upload', formData, (loaded, total) => {
              const elapsedSec = (Date.now() - fileStartTime) / 1000;
              const speedBps = elapsedSec > 0 ? loaded / elapsedSec : 0;
              updateQueueItem(id, {
                progressPercent: Math.min(100, (loaded / total) * 100),
                loadedBytes: loaded,
                totalBytes: total,
                speedBps,
                timeRemainingSec: speedBps > 0 ? (total - loaded) / speedBps : 0,
              });
            });
          }

          updateQueueItem(id, { status: 'completed', progressPercent: 100 });
          foldersToRefreshRef.current.add(targetPath);

          if (targetPath === currentPathRef.current) {
            foldersToRefreshRef.current.delete(targetPath);
            triggerRefresh(targetPath);
          }

          const stillPending = uploadQueueRef.current.some(it => it.status === 'pending');
          if (stillPending) {
            await new Promise(res => setTimeout(res, getDynamicDelay(file.size)));
          }
        } catch (err) {
          updateQueueItem(id, { status: 'failed', error: err instanceof Error ? err.message : 'Upload failed' });
        }
      }
    } finally {
      uploadWorkerRunningRef.current = false;
      if (foldersToRefreshRef.current.has(currentPathRef.current)) {
        foldersToRefreshRef.current.delete(currentPathRef.current);
        triggerRefresh(currentPathRef.current);
      }
    }
  }, [getDynamicDelay, triggerRefresh, updateQueueItem]);

  const enqueueFiles = useCallback(async (files: File[], targetPath: string, groupId?: string) => {
    if (files.length === 0) return;
    if (groupId !== undefined) groupIdRef.current = groupId;

    let filesToUpload = files;
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(targetPath)}`);
      const data = await res.json();
      const existingNames = new Set<string>(
        (data.items || [])
          .filter((item: any) => item.type === 'file')
          .map((item: any) => item.filename as string)
      );
      filesToUpload = files.filter(f => {
        // For files inside folders (name contains '/'), check only the filename part
        const filename = f.name.includes('/') ? f.name.split('/').pop()! : f.name;
        return !existingNames.has(filename);
      });
    } catch {
      // If check fails, upload all files
    }

    if (filesToUpload.length === 0) return;

    const newItems: UploadQueueItem[] = filesToUpload.map(file => ({
      id: crypto.randomUUID(),
      file,
      targetPath,
      status: 'pending',
      progressPercent: 0,
      loadedBytes: 0,
      totalBytes: file.size,
      speedBps: 0,
      timeRemainingSec: 0,
    }));

    uploadQueueRef.current = [...uploadQueueRef.current, ...newItems];
    setUploadQueue(uploadQueueRef.current);
    setUploadPanelHidden(false);
    setUploadPanelMinimized(prev => uploadWorkerRunningRef.current ? prev : false);
    runUploadWorker();
  }, [runUploadWorker]);

  const hasActiveUploads = uploadQueue.some(it => it.status === 'pending' || it.status === 'uploading');

  const closeUploadPanel = useCallback(() => {
    if (hasActiveUploads) return;
    setUploadQueue([]);
    uploadQueueRef.current = [];
    setUploadPanelHidden(true);
    setUploadPanelMinimized(false);
  }, [hasActiveUploads]);

  const clearCompletedUploads = useCallback(() => {
    setUploadQueue(prev => {
      const next = prev.filter(it => it.status === 'pending' || it.status === 'uploading');
      uploadQueueRef.current = next;
      return next;
    });
  }, []);

  return (
    <UploadContext.Provider value={{
      uploadQueue,
      uploadPanelHidden,
      uploadPanelMinimized,
      setUploadPanelMinimized,
      enqueueFiles,
      closeUploadPanel,
      clearCompletedUploads,
      setCurrentPath,
      registerRefresh,
    }}>
      {children}
    </UploadContext.Provider>
  );
}
