'use client';

import { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react';
import { uploadWithProgress } from '@/lib/http/uploadWithProgress';
import type { DriveItem } from '@/lib/drive/types';
import { useNotification } from '@/contexts/NotificationContext';
import { pluralRu } from '@/lib/files/formatters';

export type UploadStatus = 'pending' | 'uploading' | 'completed' | 'failed' | 'canceled';

/**
 * Which storage an upload is headed for.
 *
 * The uploader itself is the same either way — the chunking, the retries, the
 * session resume — so the destination is a property of the queued file rather
 * than a second copy of the uploader. `shared` is the drive an admin manages;
 * `personal` is the caller's own space, where the server decides the owner, the
 * group and the allowed path and ignores whatever the request says about them.
 */
export type UploadDestination = 'shared' | 'personal';

const UPLOAD_ENDPOINTS: Record<UploadDestination, {
  upload: string; session: string; finalize: string; cancel: string;
}> = {
  shared: {
    upload: '/api/upload',
    session: '/api/upload/session',
    finalize: '/api/upload/finalize',
    cancel: '/api/upload/cancel',
  },
  personal: {
    upload: '/api/my/upload',
    session: '/api/my/upload/session',
    finalize: '/api/my/upload/finalize',
    cancel: '/api/my/upload/cancel',
  },
};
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
  destination?: UploadDestination | undefined;
  /**
   * The disk this file goes to, fixed when it is queued. It used to be one value
   * for the whole provider, overwritten by every enqueue — so switching disks and
   * dropping one more file sent the rest of the queue, and the remaining chunks
   * of the file in flight, to the new disk.
   */
  groupId?: string | undefined;
}

interface UploadContextValue {
  uploadQueue: UploadQueueItem[];
  uploadPanelHidden: boolean;
  uploadPanelMinimized: boolean;
  uploadQueuePaused: boolean;
  setUploadPanelMinimized: (v: boolean) => void;
  enqueueFiles: (
    files: File[],
    targetPath: string,
    groupId?: string,
    destination?: UploadDestination,
  ) => Promise<void>;
  cancelUpload: (id: string) => Promise<void>;
  cancelAllUploads: () => Promise<void>;
  pauseUploads: () => void;
  resumeUploads: () => void;
  closeUploadPanel: () => void;
  clearCompletedUploads: () => void;
  // notify context when current path changes so it can refresh
  setCurrentPath: (path: string) => void;
  registerRefresh: (cb: (path: string, item?: DriveItem) => void) => () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

const DEFAULT_CHUNK_SIZE_MB = 128;
const MIN_CHUNK_SIZE_MB = 16;
const MAX_CHUNK_SIZE_MB = 384;
const DEFAULT_INTER_CHUNK_DELAY_MS = 0;
const DEFAULT_DOCUMENT_TITLE = 'Unlimited Drive | Telegram Cloud';

interface ActiveChunkUpload {
  uploadId: string;
  groupId?: string;
  sessionKey?: string;
  legacySessionKey?: string;
}

function getClampedIntegerValue(rawValue: string | undefined, defaultValue: number, min: number, max: number): number {
  const parsed = rawValue ? Number(rawValue) : defaultValue;
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function getUploadChunkSize(): number {
  const chunkSizeMb = getClampedIntegerValue(
    process.env['NEXT_PUBLIC_UPLOAD_CHUNK_SIZE_MB'],
    DEFAULT_CHUNK_SIZE_MB,
    MIN_CHUNK_SIZE_MB,
    MAX_CHUNK_SIZE_MB,
  );
  return chunkSizeMb * 1024 * 1024;
}

function getInterChunkDelayMs(): number {
  return getClampedIntegerValue(
    process.env['NEXT_PUBLIC_UPLOAD_INTER_CHUNK_DELAY_MS'],
    DEFAULT_INTER_CHUNK_DELAY_MS,
    0,
    5000,
  );
}

export function useUpload() {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUpload must be used inside UploadProvider');
  return ctx;
}

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const { pushNotice } = useNotification();
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [uploadPanelHidden, setUploadPanelHidden] = useState(true);
  const [uploadPanelMinimized, setUploadPanelMinimized] = useState(false);
  const [uploadQueuePaused, setUploadQueuePaused] = useState(false);

  const baseDocumentTitleRef = useRef<string | null>(null);
  const uploadQueueRef = useRef<UploadQueueItem[]>([]);
  const uploadWorkerRunningRef = useRef(false);
  const uploadQueuePausedRef = useRef(false);
  const currentPathRef = useRef('/');
  const foldersToRefreshRef = useRef<Set<string>>(new Set());
  const refreshCallbacksRef = useRef<Set<(path: string, item?: DriveItem) => void>>(new Set());
  const activeUploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const activeChunkUploadsRef = useRef<Map<string, ActiveChunkUpload>>(new Map());
  const canceledItemIdsRef = useRef<Set<string>>(new Set());
  const cancelCleanupErrorsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => { uploadQueueRef.current = uploadQueue; }, [uploadQueue]);

  useEffect(() => {
    baseDocumentTitleRef.current ??= document.title || DEFAULT_DOCUMENT_TITLE;

    const trackedItems = uploadQueue.filter(item => item.status !== 'canceled' && item.status !== 'failed');
    const activeItems = trackedItems.filter(item => item.status === 'pending' || item.status === 'uploading');
    if (activeItems.length === 0) {
      if (document.body.dataset['titleOwner'] === 'upload') {
        document.title = baseDocumentTitleRef.current;
        delete document.body.dataset['titleOwner'];
      }
      return;
    }

    if (document.body.dataset['titleOwner'] === 'backup') return;

    const totalFiles = trackedItems.length;
    const uploadedFiles = trackedItems.filter(item => item.status === 'completed').length;
    const remainingFiles = activeItems.length;
    const totalBytes = trackedItems.reduce((sum, item) => sum + Math.max(item.totalBytes || item.file.size, 0), 0);
    const uploadedBytes = trackedItems.reduce((sum, item) => {
      if (item.status === 'completed') return sum + Math.max(item.totalBytes || item.file.size, 0);
      return sum + Math.max(item.loadedBytes, 0);
    }, 0);
    const progress = totalBytes > 0 ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100)) : 0;

    document.body.dataset['titleOwner'] = 'upload';
    document.title = `Загрузка ${progress}% · ${uploadedFiles}/${totalFiles} · осталось ${remainingFiles}`;
  }, [uploadQueue]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const hasActiveUploads = uploadQueueRef.current.some(item => item.status === 'pending' || item.status === 'uploading');
      if (!hasActiveUploads) return;
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const registerRefresh = useCallback((cb: (path: string, item?: DriveItem) => void) => {
    refreshCallbacksRef.current.add(cb);
    return () => { refreshCallbacksRef.current.delete(cb); };
  }, []);

  const triggerRefresh = useCallback((path: string, item?: DriveItem) => {
    refreshCallbacksRef.current.forEach(cb => cb(path, item));
  }, []);

  const setCurrentPath = useCallback((path: string) => {
    currentPathRef.current = path;
    if (foldersToRefreshRef.current.has(path)) {
      foldersToRefreshRef.current.delete(path);
      triggerRefresh(path);
    }
  }, [triggerRefresh]);

  const updateQueueItem = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    setUploadQueue(prev => {
      const next = prev.map(it => it.id === id ? { ...it, ...patch } : it);
      uploadQueueRef.current = next;
      return next;
    });
  }, []);

  const setUploadPhase = useCallback((id: string, patch: Partial<UploadQueueItem>) => {
    updateQueueItem(id, patch);
  }, [updateQueueItem]);

  const runUploadWorker = useCallback(async () => {
    if (uploadWorkerRunningRef.current) return;
    uploadWorkerRunningRef.current = true;

    // Keep chunks below the proxy body limit because the route starts with req.formData().
    const CHUNK_SIZE = getUploadChunkSize();
    const INTER_CHUNK_DELAY_MS = getInterChunkDelayMs();
    const DIRECT_UPLOAD_MAX_SIZE = 10 * 1024 * 1024;
    const CHUNK_MAX_RETRIES = 4;
    const CHUNK_RETRY_DELAYS_MS = [3000, 10000, 30000, 60000];
    const STALLED_PROGRESS_THRESHOLD_MS = 15000;

    const createCancelError = () => new DOMException('Upload canceled', 'AbortError');
    const createPauseError = () => new DOMException('Upload paused', 'AbortError');
    const isCancelError = (err: unknown) => (
      err instanceof DOMException && err.name === 'AbortError'
    ) || (
      err instanceof Error && (err.name === 'AbortError' || err.message === 'Upload canceled')
    );
    const isPauseError = (err: unknown) => (
      err instanceof Error && err.message === 'Upload paused'
    );
    const isItemCanceled = (id: string) => canceledItemIdsRef.current.has(id);
    const isQueuePaused = () => uploadQueuePausedRef.current;
    const throwIfCanceled = (id: string) => {
      if (isItemCanceled(id)) throw createCancelError();
    };
    const throwIfPaused = () => {
      if (isQueuePaused()) throw createPauseError();
    };
    const setActiveChunkUpload = (
      id: string,
      uploadId: string,
      groupId: string | undefined,
      sessionKey?: string,
      legacySessionKey?: string,
    ) => {
      const activeUpload: ActiveChunkUpload = { uploadId };
      if (groupId !== undefined) activeUpload.groupId = groupId;
      if (sessionKey) activeUpload.sessionKey = sessionKey;
      if (legacySessionKey) activeUpload.legacySessionKey = legacySessionKey;
      activeChunkUploadsRef.current.set(id, activeUpload);
    };

    const markProgress = (id: string, patch: Partial<UploadQueueItem>) => {
      if (isItemCanceled(id)) return;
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
      uploadUrl: string,
    ): Promise<void> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < CHUNK_MAX_RETRIES; attempt++) {
        throwIfPaused();
        throwIfCanceled(id);
        try {
          setUploadPhase(id, {
            phase: 'uploading-chunk',
            phaseLabel: `Чанк ${chunkIndex + 1} из ${totalChunks}`,
            chunkIndex,
            totalChunks,
            retryAttempt: attempt > 0 ? attempt + 1 : undefined,
            isResuming,
          });
          const controller = new AbortController();
          activeUploadControllersRef.current.set(id, controller);
          try {
            await uploadWithProgress(uploadUrl, formData, (loaded) => {
              if (!isItemCanceled(id)) onProgress(loaded);
            }, { signal: controller.signal });
          } finally {
            if (activeUploadControllersRef.current.get(id) === controller) {
              activeUploadControllersRef.current.delete(id);
            }
          }
          throwIfCanceled(id);
          return;
        } catch (err) {
          lastErr = err;
          if (isCancelError(err) || isItemCanceled(id)) throw createCancelError();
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
          throwIfPaused();
        }
      }
      throw lastErr;
    };

    try {
      while (true) {
        if (isQueuePaused()) break;
        const next = uploadQueueRef.current.find(it => it.status === 'pending' && !isItemCanceled(it.id));
        if (!next) break;

        updateQueueItem(next.id, { status: 'uploading', progressPercent: 0, error: undefined });
        const { file, targetPath, id, groupId } = next;
        const endpoints = UPLOAD_ENDPOINTS[next.destination ?? 'shared'];
        let uploadedItem: DriveItem | undefined;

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
          throwIfPaused();
          if (file.size > DIRECT_UPLOAD_MAX_SIZE) {
            // Persist uploadId in sessionStorage so resume survives page refresh
            const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
            const sessionKey = `upload_id:${file.name}:${file.size}:${targetPath}:${CHUNK_SIZE}:${totalChunks}`;
            const legacySessionKey = `upload_id:${file.name}:${file.size}:${targetPath}`;
            const storedUploadId = sessionStorage.getItem(sessionKey) ?? sessionStorage.getItem(legacySessionKey);
            let uploadId = storedUploadId ?? crypto.randomUUID();
            const fileStartTime = Date.now();
            setActiveChunkUpload(id, uploadId, groupId, sessionKey, legacySessionKey);

            setUploadPhase(id, {
              phase: 'checking-session',
              phaseLabel: 'Проверяем уже загруженные части...',
              totalChunks,
              lastProgressAt: Date.now(),
            });
            throwIfCanceled(id);

            // Check server for already-uploaded chunks (resume support)
            let uploadedChunkIndexes = new Set<number>();
            try {
              const sessionParams = new URLSearchParams({
                uploadId,
                filename: file.name,
                path: targetPath,
                originalSize: String(file.size),
                totalChunks: String(totalChunks),
                chunkSize: String(CHUNK_SIZE),
                // Which version of the file this is; without it a same-sized
                // edited file resumed from an older upload's chunks.
                fingerprint: String(file.lastModified),
              });
              if (storedUploadId) sessionParams.set('uploadId', storedUploadId);
              const sessionRes = await fetch(`${endpoints.session}?${sessionParams.toString()}`);
              if (sessionRes.ok) {
                const sessionData = await sessionRes.json();
                if (sessionData.exists && sessionData.compatible === false) {
                  uploadId = crypto.randomUUID();
                  sessionStorage.setItem(sessionKey, uploadId);
                  setActiveChunkUpload(id, uploadId, groupId, sessionKey, legacySessionKey);
                  setUploadPhase(id, {
                    phase: 'checking-session',
                    phaseLabel: 'Схема чанков изменилась, начинаем новую сессию...',
                    totalChunks,
                    lastProgressAt: Date.now(),
                  });
                } else if (sessionData.exists && sessionData.status !== 'completed') {
                  if (typeof sessionData.uploadId === 'string' && sessionData.uploadId) {
                    uploadId = sessionData.uploadId;
                    setActiveChunkUpload(id, uploadId, groupId, sessionKey, legacySessionKey);
                  }
                  uploadedChunkIndexes = new Set<number>(sessionData.uploadedChunkIndexes ?? []);
                }
              }
            } catch {}
            throwIfCanceled(id);
            sessionStorage.setItem(sessionKey, uploadId);
            if (legacySessionKey !== sessionKey) sessionStorage.removeItem(legacySessionKey);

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
              throwIfPaused();
              throwIfCanceled(id);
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
              if (groupId !== undefined) formData.append('groupId', groupId);
              formData.append('chunkMetadata', JSON.stringify({
                filename: file.name, path: targetPath, uploadId,
                chunkIndex, totalChunks, originalSize: file.size,
                fingerprint: String(file.lastModified),
                chunkSize: CHUNK_SIZE,
                mimeType: file.type || 'application/octet-stream',
              }));

              await uploadChunkWithRetry(id, formData, (loaded) => {
                const currentChunkLoaded = Math.min(chunkBlob.size, loaded);
                const overallLoaded = previousChunksLoaded + currentChunkLoaded;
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
              }, chunkIndex, totalChunks, file.name, isResuming, endpoints.upload);

              throwIfCanceled(id);
              previousChunksLoaded += chunkBlob.size;
              if (chunkIndex < totalChunks - 1 && INTER_CHUNK_DELAY_MS > 0) {
                setUploadPhase(id, {
                  phase: 'waiting-between-chunks',
                  phaseLabel: `Подготавливаем следующий чанк через ${Math.ceil(INTER_CHUNK_DELAY_MS / 1000)}с`,
                  chunkIndex,
                  totalChunks,
                  isResuming,
                  lastProgressAt: Date.now(),
                });
                await new Promise(res => setTimeout(res, INTER_CHUNK_DELAY_MS));
                throwIfPaused();
                throwIfCanceled(id);
                applyStalledState();
              }
            }

            throwIfCanceled(id);
            setUploadPhase(id, {
              phase: 'finalizing',
              phaseLabel: 'Финализируем файл после загрузки частей...',
              totalChunks,
              isResuming,
              lastProgressAt: Date.now(),
            });

            // Finalize: create logical file record in disk index
            const finalizeRes = await fetch(endpoints.finalize, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                uploadId,
                groupId,
              }),
            });
            if (!finalizeRes.ok) {
              const err = await finalizeRes.json().catch(() => ({}));
              throw new Error(err.error || `Finalize failed (${finalizeRes.status})`);
            }
            const finalizeData = await finalizeRes.json().catch(() => ({}));
            uploadedItem = finalizeData.item;

            throwIfCanceled(id);
            sessionStorage.removeItem(sessionKey);
            activeChunkUploadsRef.current.delete(id);
          } else {

            setUploadPhase(id, {
              phaseLabel: 'Загружаем файл...',
              lastProgressAt: Date.now(),
            });

            const fileStartTime = Date.now();
            const uploadId = crypto.randomUUID();
            const formData = new FormData();
            formData.append('file', file);
            formData.append('path', targetPath);
            formData.append('uploadId', uploadId);
            if (groupId !== undefined) formData.append('groupId', groupId);
            setActiveChunkUpload(id, uploadId, groupId);

            throwIfCanceled(id);
            const controller = new AbortController();
            activeUploadControllersRef.current.set(id, controller);
            try {
              const uploadData = await uploadWithProgress(endpoints.upload, formData, (loaded, total) => {
                if (isItemCanceled(id)) return;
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
              }, { signal: controller.signal });
              uploadedItem = (uploadData as { item?: DriveItem } | undefined)?.item;
            } finally {
              if (activeUploadControllersRef.current.get(id) === controller) {
                activeUploadControllersRef.current.delete(id);
              }
            }
            throwIfCanceled(id);
          }

          throwIfCanceled(id);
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
          const uploadedPath = uploadedItem?.path ?? targetPath;
          foldersToRefreshRef.current.add(uploadedPath);

          if (uploadedPath === currentPathRef.current) {
            foldersToRefreshRef.current.delete(uploadedPath);
            triggerRefresh(uploadedPath, uploadedItem);
          } else if (targetPath !== uploadedPath && targetPath === currentPathRef.current) {
            triggerRefresh(targetPath);
          }

          const stillPending = uploadQueueRef.current.some(it => it.status === 'pending');
          if (stillPending && !isQueuePaused()) {
            await new Promise(res => setTimeout(res, Math.min(1500, INTER_CHUNK_DELAY_MS)));
          }
        } catch (err) {
          if (isPauseError(err) || (isQueuePaused() && isCancelError(err) && !isItemCanceled(id))) {
            updateQueueItem(id, {
              status: 'pending',
              phase: undefined,
              phaseLabel: 'Пауза',
              retryAttempt: undefined,
            });
          } else if (isCancelError(err) || isItemCanceled(id)) {
            const cleanupError = cancelCleanupErrorsRef.current.get(id);
            if (cleanupError) {
              updateQueueItem(id, {
                status: 'failed',
                error: cleanupError,
                phase: undefined,
                phaseLabel: 'Не удалось удалить загруженные части',
                retryAttempt: undefined,
              });
            } else {
              updateQueueItem(id, {
                status: 'canceled',
                error: undefined,
                phase: undefined,
                phaseLabel: 'Загрузка отменена',
                retryAttempt: undefined,
              });
            }
          } else {
            setUploadPanelHidden(false);
            setUploadPanelMinimized(false);
            updateQueueItem(id, {
              status: 'failed',
              error: err instanceof Error ? err.message : 'Upload failed',
              phaseLabel: 'Загрузка остановлена из-за ошибки',
            });
          }
        } finally {
          activeUploadControllersRef.current.delete(id);
          activeChunkUploadsRef.current.delete(id);
        }
      }
    } finally {
      uploadWorkerRunningRef.current = false;
      if (foldersToRefreshRef.current.has(currentPathRef.current)) {
        foldersToRefreshRef.current.delete(currentPathRef.current);
        triggerRefresh(currentPathRef.current);
      }
    }
  }, [triggerRefresh, updateQueueItem]);

  const enqueueFiles = useCallback(async (
    files: File[],
    targetPath: string,
    groupId?: string,
    destination: UploadDestination = 'shared',
  ) => {
    if (files.length === 0) return;
    // A personal upload's disk is decided by the server from the account.
    const itemGroupId = destination === 'personal' ? undefined : groupId;

    let filesToUpload = files;
    try {
      // The existing-names check reads the same listing the upload writes into.
      // A personal upload must not ask the shared endpoint: it would be answered
      // about a folder the user cannot see, and every name would look free.
      const listing = destination === 'personal' ? '/api/my/files' : '/api/files';
      const groupParam = itemGroupId === undefined
        ? ''
        : `&groupId=${encodeURIComponent(itemGroupId)}`;
      // `limit=0`: every name in the folder, not the first page of 100.
      const res = await fetch(`${listing}?path=${encodeURIComponent(targetPath)}&limit=0${groupParam}`);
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

    // Said out loud. Same-name files were dropped here without a word, so
    // re-uploading an edited "report.pdf" looked like it had worked.
    const skipped = files.length - filesToUpload.length;
    if (skipped > 0) {
      pushNotice(
        `Пропущено ${skipped} ${pluralRu(skipped, ['файл', 'файла', 'файлов'])}: в папке уже есть файлы с такими именами`,
        'info',
      );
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
      destination,
      groupId: itemGroupId,
    }));

    uploadQueueRef.current = [...uploadQueueRef.current, ...newItems];
    setUploadQueue(uploadQueueRef.current);
    setUploadPanelHidden(false);
    setUploadPanelMinimized(prev => uploadWorkerRunningRef.current ? prev : false);
    runUploadWorker();
  }, [pushNotice, runUploadWorker]);

  const cancelUpload = useCallback(async (id: string) => {
    const item = uploadQueueRef.current.find(it => it.id === id);
    if (!item || item.status === 'completed' || item.status === 'failed' || item.status === 'canceled') return;

    canceledItemIdsRef.current.add(id);
    cancelCleanupErrorsRef.current.delete(id);
    activeUploadControllersRef.current.get(id)?.abort();

    updateQueueItem(id, {
      status: 'canceled',
      error: undefined,
      phase: undefined,
      phaseLabel: 'Отменяем загрузку...',
      retryAttempt: undefined,
    });

    const chunkUpload = activeChunkUploadsRef.current.get(id);
    if (chunkUpload?.sessionKey) sessionStorage.removeItem(chunkUpload.sessionKey);
    if (chunkUpload?.legacySessionKey) sessionStorage.removeItem(chunkUpload.legacySessionKey);

    if (!chunkUpload?.uploadId) {
      return;
    }

    try {
      // The destination comes off the queue item: cancelling a personal upload
      // through the shared endpoint would be refused as admin-only, and the
      // reservation it holds would sit until its deadline.
      const destination = uploadQueueRef.current.find(it => it.id === id)?.destination ?? 'shared';
      const res = await fetch(UPLOAD_ENDPOINTS[destination].cancel, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId: chunkUpload.uploadId,
          groupId: chunkUpload.groupId,
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Cancel failed (${res.status})`);
      }

      cancelCleanupErrorsRef.current.delete(id);
      activeChunkUploadsRef.current.delete(id);
      updateQueueItem(id, {
        status: 'canceled',
        error: undefined,
        phase: undefined,
        phaseLabel: 'Загрузка отменена, части удалены',
        retryAttempt: undefined,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to cancel upload';
      cancelCleanupErrorsRef.current.set(id, message);
      updateQueueItem(id, {
        status: 'failed',
        error: message,
        phase: undefined,
        phaseLabel: 'Не удалось удалить загруженные части',
        retryAttempt: undefined,
      });
    }
  }, [updateQueueItem]);

  const pauseUploads = useCallback(() => {
    uploadQueuePausedRef.current = true;
    setUploadQueuePaused(true);
    for (const controller of activeUploadControllersRef.current.values()) {
      controller.abort();
    }
    setUploadQueue(prev => {
      const next = prev.map(item => (
        item.status === 'pending' || item.status === 'uploading'
          ? {
              ...item,
              status: 'pending' as const,
              phase: undefined,
              phaseLabel: 'Пауза',
              retryAttempt: undefined,
            }
          : item
      ));
      uploadQueueRef.current = next;
      return next;
    });
    setUploadPanelHidden(false);
  }, []);

  const resumeUploads = useCallback(() => {
    uploadQueuePausedRef.current = false;
    setUploadQueuePaused(false);
    setUploadPanelHidden(false);
    setUploadQueue(prev => {
      const next = prev.map(item => (
        item.status === 'pending' && item.phaseLabel === 'Пауза'
          ? { ...item, phaseLabel: 'Ожидает возобновления' }
          : item
      ));
      uploadQueueRef.current = next;
      return next;
    });
    runUploadWorker();
  }, [runUploadWorker]);

  const cancelAllUploads = useCallback(async () => {
    uploadQueuePausedRef.current = false;
    setUploadQueuePaused(false);
    const ids = uploadQueueRef.current
      .filter(item => item.status === 'pending' || item.status === 'uploading')
      .map(item => item.id);
    await Promise.all(ids.map(id => cancelUpload(id)));
  }, [cancelUpload]);

  const hasActiveUploads = uploadQueue.some(it => it.status === 'pending' || it.status === 'uploading');

  const closeUploadPanel = useCallback(() => {
    if (hasActiveUploads) return;
    setUploadQueue([]);
    uploadQueueRef.current = [];
    activeUploadControllersRef.current.clear();
    activeChunkUploadsRef.current.clear();
    canceledItemIdsRef.current.clear();
    cancelCleanupErrorsRef.current.clear();
    setUploadPanelHidden(true);
    setUploadPanelMinimized(false);
  }, [hasActiveUploads]);

  const clearCompletedUploads = useCallback(() => {
    setUploadQueue(prev => {
      const next = prev.filter(it => it.status === 'pending' || it.status === 'uploading');
      uploadQueueRef.current = next;
      const activeIds = new Set(next.map(it => it.id));
      for (const canceledId of canceledItemIdsRef.current) {
        if (!activeIds.has(canceledId)) canceledItemIdsRef.current.delete(canceledId);
      }
      for (const cleanupErrorId of cancelCleanupErrorsRef.current.keys()) {
        if (!activeIds.has(cleanupErrorId)) cancelCleanupErrorsRef.current.delete(cleanupErrorId);
      }
      return next;
    });
  }, []);

  return (
    <UploadContext.Provider value={{
      uploadQueue,
      uploadPanelHidden,
      uploadPanelMinimized,
      uploadQueuePaused,
      setUploadPanelMinimized,
      enqueueFiles,
      cancelUpload,
      cancelAllUploads,
      pauseUploads,
      resumeUploads,
      closeUploadPanel,
      clearCompletedUploads,
      setCurrentPath,
      registerRefresh,
    }}>
      {children}
    </UploadContext.Provider>
  );
}
