'use client';

import { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react';
import type { DriveItem } from '@/lib/drive/types';

export type DownloadStatus =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'paused'
  | 'assembling'
  | 'done'
  | 'error'
  | 'cancelled';

export interface DownloadTask {
  id: string;
  itemId: number;
  filename: string;
  totalSize: number;
  downloadedBytes: number;
  currentChunk: number;
  totalChunks: number;
  status: DownloadStatus;
  phaseLabel: string;
  speedBps: number;
  destinationPath?: string;
  error?: string;
}

interface DownloadContextValue {
  downloads: DownloadTask[];
  panelHidden: boolean;
  panelMinimized: boolean;
  setPanelMinimized: (v: boolean) => void;
  startDownload: (item: DriveItem, groupId?: string) => void;
  pauseDownload: (id: string) => void;
  resumeDownload: (id: string) => void;
  cancelDownload: (id: string) => void;
  dismissDownload: (id: string) => void;
  closePanel: () => void;
}

interface ServerDownloadJob {
  id: string;
  itemId: number;
  filename: string;
  totalSize: number;
  downloadedBytes: number;
  currentChunk: number;
  totalChunks: number;
  status: DownloadStatus;
  phaseLabel: string;
  speedBps: number;
  destinationPath?: string;
  error?: string;
}

const DownloadContext = createContext<DownloadContextValue | null>(null);

export function useDownload() {
  const ctx = useContext(DownloadContext);
  if (!ctx) throw new Error('useDownload must be used inside DownloadProvider');
  return ctx;
}

function isActiveStatus(status: DownloadStatus): boolean {
  return status === 'queued' ||
    status === 'preparing' ||
    status === 'downloading' ||
    status === 'assembling' ||
    status === 'paused';
}

function jobToTask(job: ServerDownloadJob): DownloadTask {
  const task: DownloadTask = {
    id: job.id,
    itemId: job.itemId,
    filename: job.filename,
    totalSize: job.totalSize,
    downloadedBytes: job.downloadedBytes,
    currentChunk: job.currentChunk,
    totalChunks: job.totalChunks,
    status: job.status,
    phaseLabel: job.phaseLabel,
    speedBps: job.speedBps,
  };

  if (job.destinationPath) task.destinationPath = job.destinationPath;
  if (job.error) task.error = job.error;
  return task;
}

export function DownloadProvider({ children }: { children: React.ReactNode }) {
  const [downloads, setDownloads] = useState<DownloadTask[]>([]);
  const [panelHidden, setPanelHidden] = useState(true);
  const [panelMinimized, setPanelMinimized] = useState(false);
  const downloadsRef = useRef<DownloadTask[]>([]);
  const pollTimersRef = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      const hasActive = downloadsRef.current.some(d => isActiveStatus(d.status));
      if (hasActive) {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  useEffect(() => {
    return () => {
      for (const timer of pollTimersRef.current.values()) {
        clearInterval(timer);
      }
      pollTimersRef.current.clear();
    };
  }, []);

  const upsertTask = useCallback((task: DownloadTask) => {
    setDownloads(prev => {
      const exists = prev.some(d => d.id === task.id);
      const next = exists
        ? prev.map(d => d.id === task.id ? task : d)
        : [...prev, task];
      downloadsRef.current = next;
      return next;
    });
  }, []);

  const update = useCallback((id: string, patch: Partial<DownloadTask>) => {
    setDownloads(prev => {
      const next = prev.map(d => d.id === id ? { ...d, ...patch } : d);
      downloadsRef.current = next;
      return next;
    });
  }, []);

  const stopPolling = useCallback((id: string) => {
    const timer = pollTimersRef.current.get(id);
    if (!timer) return;
    clearInterval(timer);
    pollTimersRef.current.delete(id);
  }, []);

  const pollJobOnce = useCallback(async (id: string) => {
    const res = await fetch(`/api/download/status?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Download status failed (${res.status})`);
    }
    const data = await res.json();
    const task = jobToTask(data.job);
    upsertTask(task);
    if (!isActiveStatus(task.status)) {
      stopPolling(id);
    }
  }, [stopPolling, upsertTask]);

  const startPolling = useCallback((id: string) => {
    if (pollTimersRef.current.has(id)) return;
    const timer = setInterval(() => {
      pollJobOnce(id).catch(err => {
        update(id, {
          status: 'error',
          error: err instanceof Error ? err.message : 'Не удалось обновить статус',
          phaseLabel: 'Скачивание остановлено',
        });
        stopPolling(id);
      });
    }, 1000);
    pollTimersRef.current.set(id, timer);
  }, [pollJobOnce, stopPolling, update]);

  const startDownload = useCallback((item: DriveItem, groupId?: string) => {
    if (item.type === 'folder') return;

    const start = async () => {
      try {
        const res = await fetch('/api/download/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ itemId: item.id, groupId }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `Download start failed (${res.status})`);
        }

        const data = await res.json();
        const task = jobToTask(data.job);
        upsertTask(task);
        setPanelHidden(false);
        setPanelMinimized(false);
        startPolling(task.id);
        pollJobOnce(task.id).catch(() => {});
      } catch (err) {
        const task: DownloadTask = {
          id: crypto.randomUUID(),
          itemId: item.id,
          filename: item.filename || item.name || 'download',
          totalSize: item.size || 0,
          downloadedBytes: 0,
          currentChunk: 0,
          totalChunks: item.isChunked && item.chunkIds?.length ? item.chunkIds.length : 1,
          status: 'error',
          phaseLabel: 'Не удалось начать скачивание',
          speedBps: 0,
          error: err instanceof Error ? err.message : 'Не удалось начать скачивание',
        };
        upsertTask(task);
        setPanelHidden(false);
        setPanelMinimized(false);
      }
    };

    start();
  }, [pollJobOnce, startPolling, upsertTask]);

  const control = useCallback(async (id: string, action: 'pause' | 'resume' | 'cancel') => {
    try {
      const res = await fetch('/api/download/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Download control failed (${res.status})`);
      }
      const data = await res.json();
      const task = jobToTask(data.job);
      upsertTask(task);
      if (action === 'resume') startPolling(id);
      if (!isActiveStatus(task.status)) stopPolling(id);
    } catch (err) {
      update(id, {
        status: 'error',
        error: err instanceof Error ? err.message : 'Не удалось выполнить действие',
        phaseLabel: 'Скачивание остановлено',
      });
      stopPolling(id);
    }
  }, [startPolling, stopPolling, update, upsertTask]);

  const pauseDownload = useCallback((id: string) => {
    control(id, 'pause');
  }, [control]);

  const resumeDownload = useCallback((id: string) => {
    control(id, 'resume');
  }, [control]);

  const cancelDownload = useCallback((id: string) => {
    control(id, 'cancel');
  }, [control]);

  const dismissDownload = useCallback((id: string) => {
    stopPolling(id);
    setDownloads(prev => {
      const next = prev.filter(d => d.id !== id);
      downloadsRef.current = next;
      if (next.length === 0) setPanelHidden(true);
      return next;
    });
  }, [stopPolling]);

  const closePanel = useCallback(() => {
    const hasActive = downloadsRef.current.some(d => isActiveStatus(d.status));
    if (hasActive) return;
    for (const timer of pollTimersRef.current.values()) {
      clearInterval(timer);
    }
    pollTimersRef.current.clear();
    setDownloads([]);
    downloadsRef.current = [];
    setPanelHidden(true);
    setPanelMinimized(false);
  }, []);

  return (
    <DownloadContext.Provider value={{
      downloads,
      panelHidden,
      panelMinimized,
      setPanelMinimized,
      startDownload,
      pauseDownload,
      resumeDownload,
      cancelDownload,
      dismissDownload,
      closePanel,
    }}>
      {children}
    </DownloadContext.Provider>
  );
}
