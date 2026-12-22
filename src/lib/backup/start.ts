import { createLogger } from '@/lib/logger';
import { claimBackupSlot, readState, resumeBackupSlot } from './state';
import { normalizeGroupId, runBackup } from './runner';

const logger = createLogger('backup');

export type StartBackupResult = { ok: true; resumed: boolean } | { ok: false; error: string };

/**
 * Starts a backup in the background, or continues a stopped one between the
 * same groups. Shared by the start route and the automatic backup, so both go
 * through the same slot.
 */
export function startBackup(sourceGroupId: string, targetGroupIds: string[]): StartBackupResult {
  const normSource = normalizeGroupId(sourceGroupId);
  const normTargets = targetGroupIds.map(normalizeGroupId);
  const existing = readState();

  const isResume = existing !== null
    && (existing.status === 'paused' || existing.status === 'interrupted')
    && existing.sourceGroupId === normSource
    && JSON.stringify([...existing.targetGroupIds].sort()) === JSON.stringify([...normTargets].sort());

  // On a resume, a fresh run id, so the runner that was paused — possibly still
  // inside its last Telegram call — finds the row taken and leaves; the new one
  // waits for that before it starts (see runBackup).
  const runId = isResume ? resumeBackupSlot() : claimBackupSlot(normSource, normTargets);
  if (runId === null) return { ok: false, error: 'Backup already in progress' };

  runBackup(normSource, normTargets, runId, isResume).catch((err: unknown) =>
    logger.error('runBackup failed', { message: err instanceof Error ? err.message : String(err) }));
  return { ok: true, resumed: isResume };
}
