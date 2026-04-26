'use client';

import { useEffect, useRef } from 'react';

interface UploadStats {
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  total: number;
}

interface FileStatusUpdate {
  filename: string;
  status: string;
  errorMessage?: string;
}

interface UseUploadPollingOptions {
  isUploading: boolean;
  batchId: string | null;
  onUploadComplete: () => void;
  onStatsUpdate: (stats: UploadStats) => void;
  onWorkerUpdate: (isPaused: boolean, isOffline: boolean) => void;
  onFilesUpdate: (items: FileStatusUpdate[]) => void;
}

export function useUploadPolling({
  isUploading,
  batchId,
  onUploadComplete,
  onStatsUpdate,
  onWorkerUpdate,
  onFilesUpdate,
}: UseUploadPollingOptions) {
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (!isUploading || !batchId) return;

    pollIntervalRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/upload-status?batchId=${batchId}`);
        const data = await res.json();

        onStatsUpdate(data.stats);
        onWorkerUpdate(data.worker?.isPaused ?? false, data.worker?.isOffline ?? false);

        if (data.batchItems) {
          onFilesUpdate(data.batchItems);
        }

        if (data.stats.pending === 0 && data.stats.processing === 0 && !data.worker?.isPaused) {
          if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
          onUploadComplete();
        }
      } catch {}
    }, 2000);

    return () => {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    };
  }, [isUploading, batchId, onUploadComplete, onStatsUpdate, onWorkerUpdate, onFilesUpdate]);
}
