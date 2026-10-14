'use client';

import { useState, useEffect } from 'react';

export type BackupStatus = 'idle' | 'running' | 'paused' | 'interrupted' | 'completed' | 'failed';

interface SkippedFile { filename: string; path: string; reason: string; }
interface FailedFile { filename: string; path: string; reason: string; }
interface TargetProgress { groupId: string; copied: number; skipped: number; failed: number; status: string; }

export interface BackupState {
  status: BackupStatus;
  sourceGroupId?: string;
  targetGroupIds?: string[];
  startedAt?: number;
  total: number;
  copied: number;
  skipped: number;
  failed: number;
  lastProcessedIndex?: number;
  currentFile?: string;
  nextAllowedAt?: number;
  errors?: string[];
  skippedFiles?: SkippedFile[];
  failedFiles?: FailedFile[];
  targets?: TargetProgress[];
}

const DEFAULT_DOCUMENT_TITLE = 'Unlimited Drive | Telegram Cloud';

/**
 * How far a run has got, in source files.
 *
 * `total` counts source files, but `copied` and `failed` count copies — one per
 * target — and `skipped` starts each pass with every target's own files that
 * are already there. Measured against `total` alone, as the bar and the title
 * were, a run with two targets passed 100% half way through. Dividing by the
 * number of targets puts "processed" back in the unit of `total`.
 */
export function backupProgress(state: BackupState): { processedFiles: number; percent: number; targetCount: number } {
  const fromTargets = state.targets?.length ?? 0;
  const targetCount = Math.max(1, fromTargets > 0 ? fromTargets : state.targetGroupIds?.length ?? 0);
  const processedCopies = state.copied + state.skipped + state.failed;
  if (state.total <= 0) return { processedFiles: 0, percent: 0, targetCount };
  const ratio = Math.min(1, processedCopies / (state.total * targetCount));
  return {
    processedFiles: Math.min(state.total, Math.round(processedCopies / targetCount)),
    percent: Math.round(ratio * 100),
    targetCount,
  };
}

export function useBackupRunner(groups: { id: string }[]) {
  const [backupState, setBackupState] = useState<BackupState>({ status: 'idle', total: 0, copied: 0, skipped: 0, failed: 0 });
  const [sourceId, setSourceId] = useState('');
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState('');
  const [baseDocumentTitle] = useState(() => {
    if (typeof document === 'undefined') return DEFAULT_DOCUMENT_TITLE;
    return document.title || DEFAULT_DOCUMENT_TITLE;
  });

  const fetchStatus = async () => {
    const res = await fetch('/api/backup/status');
    const data: BackupState = await res.json();
    setBackupState(data);
  };


  useEffect(() => {
    if (backupState.status !== 'running' && backupState.status !== 'paused') return;
    const interval = setInterval(fetchStatus, 5000);
    return () => clearInterval(interval);
  }, [backupState.status]);

  useEffect(() => {
    if (backupState.status !== 'running') {
      if (document.body.dataset['titleOwner'] === 'backup') {
        document.title = baseDocumentTitle;
        delete document.body.dataset['titleOwner'];
      }
      return;
    }

    const { processedFiles, percent } = backupProgress(backupState);
    const remainingFiles = Math.max(backupState.total - processedFiles, 0);
    const remainingPercent = backupState.total > 0 ? Math.max(0, 100 - percent) : 100;

    document.body.dataset['titleOwner'] = 'backup';
    document.title = `Бэкап: осталось ${remainingPercent}% · ${remainingFiles} файлов`;

    return () => {
      if (document.body.dataset['titleOwner'] === 'backup') {
        document.title = baseDocumentTitle;
        delete document.body.dataset['titleOwner'];
      }
    };
  }, [backupState, baseDocumentTitle]);

  useEffect(() => {
    const active = groups.find((g: any) => g.role === 'active');
    const backup = groups.find((g: any) => g.role === 'backup');
    if (active && !sourceId) setSourceId(active.id);
    if (backup && targetIds.length === 0) setTargetIds([backup.id]);
  }, [groups]);

  const toggleTarget = (id: string) => {
    setTargetIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const startBackup = async () => {
    if (!sourceId || targetIds.length === 0) return;
    setError(''); setStarting(true);
    try {
      const res = await fetch('/api/backup/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceGroupId: sourceId, targetGroupIds: targetIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await fetchStatus();
    } catch (e: any) { setError(e.message); }
    finally { setStarting(false); }
  };

  const pauseBackup = async () => {
    setPausing(true);
    try {
      await fetch('/api/backup/pause', { method: 'POST' });
      await fetchStatus();
    } catch (e: any) { setError(e.message); }
    finally { setPausing(false); }
  };

  const resetBackup = async () => {
    try {
      const res = await fetch('/api/backup/status', { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to reset');
      }
      setBackupState({ status: 'idle', total: 0, copied: 0, skipped: 0, failed: 0 });
    } catch (e: any) { setError(e.message); }
  };

  const isResumable = backupState.status === 'paused' || backupState.status === 'interrupted';
  const canStart = !!(sourceId && targetIds.length > 0 && backupState.status !== 'running' && !starting);
  const progress = backupProgress(backupState).percent;
  const rateLimitWaitSec = backupState.nextAllowedAt && backupState.nextAllowedAt > Date.now()
    ? Math.ceil((backupState.nextAllowedAt - Date.now()) / 1000)
    : 0;

  return {
    backupState, sourceId, setSourceId, targetIds, starting, pausing,
    error, setError,
    fetchStatus, toggleTarget, startBackup, pauseBackup, resetBackup,
    isResumable, canStart, progress, rateLimitWaitSec,
  };
}
