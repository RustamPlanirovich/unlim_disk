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

/**
 * How often to look while no backup runs. Slow, because nothing is expected to
 * change — but not never: a backup started from another tab or by the
 * scheduler has to be noticed, or the drive keeps offering uploads the server
 * then refuses with "backup in progress".
 */
const IDLE_POLL_MS = 30_000;

/**
 * The backup status, polled every `pollInterval` ms while a backup runs and
 * every IDLE_POLL_MS otherwise.
 *
 * It used to stop polling for good after the first reply that was not
 * "running", so a page opened before a backup started never learned of it and
 * the upload block never appeared. A hidden tab polls at the idle pace and
 * asks again as soon as it is shown.
 */
export function useBackupStatus(pollInterval = 5000, enabled = true) {
  const [data, setData] = useState<BackupStatusData>({ status: "idle" });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    // The last answer as text: an unchanged reply must not hand every consumer
    // (the drive page, the sidebar) a new object and a re-render.
    let lastBody = "";
    let lastStatus: BackupStatus = "idle";

    const schedule = () => {
      if (cancelled) return;
      if (timer !== null) clearTimeout(timer);
      const visible = typeof document === "undefined" || document.visibilityState === "visible";
      const delay = lastStatus === "running" && visible ? pollInterval : IDLE_POLL_MS;
      timer = setTimeout(() => { void poll(); }, delay);
    };

    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const res = await fetch("/api/backup/status", { cache: "no-store" });
        if (!cancelled && res.ok) {
          const body = await res.text();
          if (!cancelled && body !== lastBody) {
            const json = JSON.parse(body) as BackupStatusData;
            lastBody = body;
            lastStatus = json.status;
            setData(json);
          }
        }
      } catch {
        // A failed poll keeps the last known status; the next one tries again.
      } finally {
        inFlight = false;
        schedule();
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void poll();
    };

    void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [pollInterval, enabled]);

  return data;
}
