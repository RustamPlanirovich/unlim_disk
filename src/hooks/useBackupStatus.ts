"use client";

import { useEffect, useState } from "react";

export type BackupStatus = "idle" | "running" | "paused" | "interrupted" | "completed" | "failed";

export interface BackupStatusData {
  status: BackupStatus;
  sourceGroupId?: string;
  targetGroupIds?: string[];
  total?: number;
  copied?: number;
  skipped?: number;
  failed?: number;
  currentFile?: string;
  nextAllowedAt?: number;
}

export function useBackupStatus(pollInterval = 5000, enabled = true) {
  const [data, setData] = useState<BackupStatusData>({ status: "idle" });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const poll = async () => {
      try {
        const res = await fetch("/api/backup/status");
        if (!cancelled && res.ok) {
          const json = await res.json();
          setData(json);
          if (json.status !== "running" && intervalId) {
            clearInterval(intervalId);
            intervalId = null;
          }
        }
      } catch {}
    };

    poll();
    intervalId = setInterval(poll, pollInterval);
    return () => {
      cancelled = true;
      if (intervalId) clearInterval(intervalId);
    };
  }, [pollInterval, enabled]);

  return data;
}
