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