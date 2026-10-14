import fs from 'fs';
import path from 'path';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();
const STATUS_FILE = path.join(DATA_DIR, 'rebuild-status.json');

export interface RebuildStatus {
  rebuilding: boolean;
  startedAt: number;
  groupId: string;
  lastProcessedMessageId?: number;
  full?: boolean;
}

export function setRebuildStatus(status: RebuildStatus): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STATUS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(status), 'utf-8');
  fs.renameSync(tmp, STATUS_FILE);
}

export function clearRebuildStatus(): void {
  try { fs.unlinkSync(STATUS_FILE); } catch {}
}

/**
 * The checkpoint of a rebuild that has not finished, whether it is running now
 * or died on the way. Unlike getRebuildStatus, which answers "is one running".
 */
export function getRebuildCheckpoint(): RebuildStatus | null {
  try {
    if (!fs.existsSync(STATUS_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'));
    return raw && typeof raw.groupId === 'string' ? raw as RebuildStatus : null;
  } catch {
    return null;
  }
}

/** Keeps the checkpoint of a failed rebuild, so the next one can resume from it. */
export function markRebuildStopped(): void {
  const checkpoint = getRebuildCheckpoint();
  if (checkpoint) setRebuildStatus({ ...checkpoint, rebuilding: false });
}

export function getRebuildStatus(): RebuildStatus | null {
  try {
    if (!fs.existsSync(STATUS_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'));
    if (raw && raw.rebuilding) return raw as RebuildStatus;
    return null;
  } catch {
    return null;
  }
}