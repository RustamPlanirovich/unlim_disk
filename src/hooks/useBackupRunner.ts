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

    const processed = backupState.copied + backupState.skipped + backupState.failed;
    const remainingFiles = Math.max(backupState.total - processed, 0);
    const remainingPercent = backupState.total > 0
      ? Math.max(0, 100 - Math.round((processed / backupState.total) * 100))
      : 100;

    document.body.dataset['titleOwner'] = 'backup';
    document.title = `Бэкап: осталось ${remainingPercent}% · ${remainingFiles} файлов`;

    return () => {
      if (document.body.dataset['titleOwner'] === 'backup') {
        document.title = baseDocumentTitle;
        delete document.body.dataset['titleOwner'];
      }
    };
  }, [backupState.status, backupState.total, backupState.copied, backupState.skipped, backupState.failed, baseDocumentTitle]);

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
  const progress = backupState.total > 0
    ? Math.round(((backupState.copied + backupState.skipped + backupState.failed) / backupState.total) * 100)
    : 0;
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
