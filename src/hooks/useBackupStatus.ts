"use client";

import { useEffect, useState } from "react";

export type BackupStatus = "idle" | "running" | "paused" | "interrupted" | "completed" | "failed";

export interface BackupStatusData {
  status: BackupStatus;
  total?: number;
  copied?: number;
  skipped?: number;
  failed?: number;
  currentFile?: string;
  nextAllowedAt?: number;
}

export function useBackupStatus(pollInterval = 5000) {
  const [data, setData] = useState<BackupStatusData>({ status: "idle" });

  useEffect(() => {
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await fetch("/api/backup/status");
        if (!cancelled && res.ok) {
          const json = await res.json();
          setData(json);
        }
      } catch {}
    };

    poll();
    // Only keep polling while backup is running
    if (data.status !== "running") return;
    const id = setInterval(poll, pollInterval);
    return () => { cancelled = true; clearInterval(id); };
  }, [pollInterval, data.status]);

  return data;
}
