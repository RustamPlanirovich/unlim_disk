'use client';

import { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react';
import { uploadWithProgress } from '@/lib/http/uploadWithProgress';

export type UploadStatus = 'pending' | 'uploading' | 'completed' | 'failed';
export type UploadPhase = 'checking-session' | 'uploading-chunk' | 'waiting-between-chunks' | 'retrying-chunk' | 'finalizing';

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
  error?: string | undefined;
  phase?: UploadPhase | undefined;
  phaseLabel?: string | undefined;
  chunkIndex?: number | undefined;
  totalChunks?: number | undefined;
  retryAttempt?: number | undefined;
  lastProgressAt?: number | undefined;
  isResuming?: boolean | undefined;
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

  const setUploadPhase = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    updateQueueItem(id, patch);
  }, [updateQueueItem]);

  const getDynamicDelay = useCallback((size: number) => {
    const baseDelay = 1500;
    const sizeDelay = Math.floor((size / (1024 * 1024)) * 300);
    return Math.min(baseDelay + sizeDelay, 5000);
  }, []);

  const runUploadWorker = useCallback(async () => {
    if (uploadWorkerRunningRef.current) return;
    uploadWorkerRunningRef.current = true;

    // Keep chunks conservative because the route currently starts with req.formData(),
    // so oversized multipart bodies can stall or fail before streamToTempFile() runs.
    const CHUNK_SIZE = 64 * 1024 * 1024;
    const DIRECT_UPLOAD_MAX_SIZE = 10 * 1024 * 1024;
    const CHUNK_MAX_RETRIES = 4;
    const CHUNK_RETRY_DELAYS_MS = [3000, 10000, 30000, 60000];
    const STALLED_PROGRESS_THRESHOLD_MS = 15000;

    const markProgress = (id: string, patch: Partial<UploadQueueItem>) => {
      updateQueueItem(id, {
        ...patch,
        lastProgressAt: Date.now(),
      });
    };

    const isNetworkError = (err: unknown) => {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      return msg.includes('network error') || msg.includes('etimedout') ||
        msg.includes('econnreset') || msg.includes('econnrefused') ||
        msg.includes('fetch failed') || msg.includes('failed to fetch');
    };

    const uploadChunkWithRetry = async (
      id: string,
      formData: FormData,
      onProgress: (loaded: number) => void,
      chunkIndex: number,
      totalChunks: number,
      filename: string,
      isResuming: boolean,
    ): Promise<void> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < CHUNK_MAX_RETRIES; attempt++) {
        try {
          setUploadPhase(id, {
            phase: 'uploading-chunk',
            phaseLabel: `Чанк ${chunkIndex + 1} из ${totalChunks}`,
            chunkIndex,
            totalChunks,
            retryAttempt: attempt > 0 ? attempt + 1 : undefined,
            isResuming,
          });
          await uploadWithProgress('/api/upload', formData, (loaded) => onProgress(loaded));
          return;
        } catch (err) {
          lastErr = err;
          const retryable = isNetworkError(err) ||
            (err instanceof Error && err.message.startsWith('Upload failed with status 5'));
          if (!retryable || attempt === CHUNK_MAX_RETRIES - 1) throw err;
          const delay = CHUNK_RETRY_DELAYS_MS[attempt] ?? CHUNK_RETRY_DELAYS_MS[CHUNK_RETRY_DELAYS_MS.length - 1] ?? 1000;
          setUploadPhase(id, {
            phase: 'retrying-chunk',
            phaseLabel: `Повтор чанка ${chunkIndex + 1} через ${Math.ceil(delay / 1000)}с`,
            chunkIndex,
            totalChunks,
            retryAttempt: attempt + 1,
            isResuming,
          });
          console.warn(`Chunk ${chunkIndex} of "${filename}" failed (attempt ${attempt + 1}), retrying in ${delay / 1000}s:`, err);
          await new Promise(res => setTimeout(res, delay));
        }
      }
      throw lastErr;
    };

    try {
      while (true) {
        const next = uploadQueueRef.current.find(it => it.status === 'pending');
        if (!next) break;

        updateQueueItem(next.id, { status: 'uploading', progressPercent: 0, error: undefined });
        const { file, targetPath, id } = next;

        const applyStalledState = () => {
          const currentItem = uploadQueueRef.current.find(it => it.id === id);
          if (
            currentItem?.status === 'uploading' &&
            currentItem.lastProgressAt &&
            Date.now() - currentItem.lastProgressAt > STALLED_PROGRESS_THRESHOLD_MS
          ) {
            setUploadPhase(id, {
              phaseLabel: 'Нет новых данных, ждём ответ сервера...',
            });
          }
        };

        try {
          if (file.size > DIRECT_UPLOAD_MAX_SIZE) {
            // Persist uploadId in sessionStorage so resume survives page refresh
            const sessionKey = `upload_id:${file.name}:${file.size}:${targetPath}`;
            let uploadId = sessionStorage.getItem(sessionKey) ?? crypto.randomUUID();
            sessionStorage.setItem(sessionKey, uploadId);

            const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
            const fileStartTime = Date.now();

            setUploadPhase(id, {
              phase: 'checking-session',
              phaseLabel: 'Проверяем уже загруженные части...',
              totalChunks,
              lastProgressAt: Date.now(),
            });

            // Check server for already-uploaded chunks (resume support)
            let uploadedChunkIndexes = new Set<number>();
            try {
              const sessionParams = new URLSearchParams({
                uploadId,
                filename: file.name,
                path: targetPath,
                originalSize: String(file.size),
                totalChunks: String(totalChunks),
              });
              const sessionRes = await fetch(`/api/upload/session?${sessionParams.toString()}`);
              if (sessionRes.ok) {
                const sessionData = await sessionRes.json();
                if (sessionData.exists && sessionData.compatible === false) {
                  uploadId = crypto.randomUUID();
                  sessionStorage.setItem(sessionKey, uploadId);
                  setUploadPhase(id, {
                    phase: 'checking-session',
                    phaseLabel: 'Схема чанков изменилась, начинаем новую сессию...',
                    totalChunks,
                    lastProgressAt: Date.now(),
                  });
                } else if (sessionData.exists && sessionData.status !== 'completed') {
                  uploadedChunkIndexes = new Set<number>(sessionData.uploadedChunkIndexes ?? []);
                }
              }
            } catch {}

            const isResuming = uploadedChunkIndexes.size > 0;

            // Calculate already-loaded bytes for progress continuity
            let previousChunksLoaded = 0;
            for (let i = 0; i < totalChunks; i++) {
              if (uploadedChunkIndexes.has(i)) {
                const start = i * CHUNK_SIZE;
                const end = Math.min(start + CHUNK_SIZE, file.size);
                previousChunksLoaded += end - start;
              }
            }

            if (previousChunksLoaded > 0) {
              const elapsedSec = (Date.now() - fileStartTime) / 1000;
              const speedBps = elapsedSec > 0 ? previousChunksLoaded / elapsedSec : 0;
              markProgress(id, {
                progressPercent: Math.min(100, (previousChunksLoaded / file.size) * 100),
                loadedBytes: previousChunksLoaded,
                totalBytes: file.size,
                speedBps,
                timeRemainingSec: speedBps > 0 ? (file.size - previousChunksLoaded) / speedBps : 0,
                isResuming,
                totalChunks,
                phase: 'checking-session',
                phaseLabel: `Найдено частей: ${uploadedChunkIndexes.size} из ${totalChunks}`,
              });
            }

            for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
              const start = chunkIndex * CHUNK_SIZE;
              const end = Math.min(start + CHUNK_SIZE, file.size);
              const chunkBlob = file.slice(start, end);

              // Skip already-uploaded chunks
              if (uploadedChunkIndexes.has(chunkIndex)) {
                setUploadPhase(id, {
                  phase: 'checking-session',
                  phaseLabel: `Продолжаем загрузку: часть ${chunkIndex + 1} уже есть`,
                  chunkIndex,
                  totalChunks,
                  isResuming,
                  lastProgressAt: Date.now(),
                });
                continue;
              }

              const formData = new FormData();
              formData.append('file', new File([chunkBlob], `${file.name}.part${chunkIndex}`));
              formData.append('path', targetPath);
              if (groupIdRef.current) formData.append('groupId', groupIdRef.current);
              formData.append('chunkMetadata', JSON.stringify({
                filename: file.name, path: targetPath, uploadId,
                chunkIndex, totalChunks, originalSize: file.size,
                mimeType: file.type || 'application/octet-stream',
              }));

              await uploadChunkWithRetry(id, formData, (loaded) => {
                const overallLoaded = previousChunksLoaded + loaded;
                const elapsedSec = (Date.now() - fileStartTime) / 1000;
                const speedBps = elapsedSec > 0 ? overallLoaded / elapsedSec : 0;
                markProgress(id, {
                  progressPercent: Math.min(100, (overallLoaded / file.size) * 100),
                  loadedBytes: overallLoaded,
                  totalBytes: file.size,
                  speedBps,
                  timeRemainingSec: speedBps > 0 ? (file.size - overallLoaded) / speedBps : 0,
                  phase: 'uploading-chunk',
                  phaseLabel: `Загружаем чанк ${chunkIndex + 1} из ${totalChunks}`,
                  chunkIndex,
                  totalChunks,
                  isResuming,
                });
              }, chunkIndex, totalChunks, file.name, isResuming);

              previousChunksLoaded += chunkBlob.size;
              if (chunkIndex < totalChunks - 1) {
                const delayMs = getDynamicDelay(chunkBlob.size);
                setUploadPhase(id, {
                  phase: 'waiting-between-chunks',
                  phaseLabel: `Подготавливаем следующий чанк через ${Math.ceil(delayMs / 1000)}с`,
                  chunkIndex,
                  totalChunks,
                  isResuming,
                  lastProgressAt: Date.now(),
                });
                await new Promise(res => setTimeout(res, delayMs));
                applyStalledState();
              }
            }

            setUploadPhase(id, {
              phase: 'finalizing',
              phaseLabel: 'Финализируем файл после загрузки частей...',
              totalChunks,
              isResuming,
              lastProgressAt: Date.now(),
            });

            // Finalize: create logical file record in disk index
            const finalizeRes = await fetch('/api/upload/finalize', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                uploadId,
                groupId: groupIdRef.current || undefined,
              }),
            });
            if (!finalizeRes.ok) {
              const err = await finalizeRes.json().catch(() => ({}));
              throw new Error(err.error || `Finalize failed (${finalizeRes.status})`);
            }

            sessionStorage.removeItem(sessionKey);
          } else {

            setUploadPhase(id, {
              phaseLabel: 'Загружаем файл...',
              lastProgressAt: Date.now(),
            });

            const fileStartTime = Date.now();
            const formData = new FormData();
            formData.append('file', file);
            formData.append('path', targetPath);
            if (groupIdRef.current) formData.append('groupId', groupIdRef.current);

            await uploadWithProgress('/api/upload', formData, (loaded, total) => {
              const elapsedSec = (Date.now() - fileStartTime) / 1000;
              const speedBps = elapsedSec > 0 ? loaded / elapsedSec : 0;
              markProgress(id, {
                progressPercent: Math.min(100, (loaded / total) * 100),
                loadedBytes: loaded,
                totalBytes: total,
                speedBps,
                timeRemainingSec: speedBps > 0 ? (total - loaded) / speedBps : 0,
                phaseLabel: 'Загружаем файл...',
              });
            });
          }

          updateQueueItem(id, {
            status: 'completed',
            progressPercent: 100,
            phase: undefined,
            phaseLabel: undefined,
            chunkIndex: undefined,
            totalChunks: undefined,
            retryAttempt: undefined,
            isResuming: undefined,
          });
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
          updateQueueItem(id, {
            status: 'failed',
            error: err instanceof Error ? err.message : 'Upload failed',
            phaseLabel: 'Загрузка остановлена из-за ошибки',
          });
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
