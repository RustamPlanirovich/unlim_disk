"use client";

import { useEffect, useState } from "react";

export interface BackupPendingData {
  /** Source files with no copy on any backup disk. */
  files: number;
  /** Their total size, for a banner that says how much work is outstanding. */
  bytes: number;
  /** Empty when the disk has no backup disk to be missing from. */
  targetGroupIds: string[];
  /** At how many files a backup starts by itself; null when it has to be started by hand. */
  autoFileCount: number | null;
}

/**
 * What is still missing from the backup disk, counted in the index.
 *
 * Returns null until the answer arrives, and on failure — a banner that blocks
 * uploads must not appear because a request did not come back. `refreshKey` is
 * anything that should trigger a recount: pass the backup status through it and
 * a finished run updates the number.
 */
export function useBackupPending(
  groupId: string,
  refreshKey: string,
  // Nullable because the caller's own answer is: an unresolved role is not yet
  // a "no", and asking before it resolves would 401 for every plain user.
  enabled: boolean | null | undefined = true,
): BackupPendingData | null {
  const [data, setData] = useState<BackupPendingData | null>(null);

  useEffect(() => {
    if (enabled !== true || !groupId) {
      setData(null);
      return;
    }
    let cancelled = false;

    fetch(`/api/backup/pending?groupId=${encodeURIComponent(groupId)}`)
      .then(response => (response.ok ? response.json() : null))
      .then((json: BackupPendingData | null) => {
        if (cancelled) return;
        setData(json && typeof json.files === 'number' ? json : null);
      })
      .catch(() => { if (!cancelled) setData(null); });

    return () => { cancelled = true; };
  }, [groupId, refreshKey, enabled]);

  return data;
}
