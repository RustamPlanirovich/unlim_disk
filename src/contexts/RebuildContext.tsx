"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

interface RebuildStatus {
  rebuilding: boolean;
  startedAt: number | null;
  /** Which disk is being rebuilt; empty when nothing is running. */
  groupId: string;
}

interface RebuildResult {
  ok: boolean;
  buckets?: number;
}

interface RebuildContextValue {
  status: RebuildStatus;
  /** `groupId` omitted rebuilds the active disk, as it always did. */
  triggerRebuild: (full?: boolean, groupId?: string) => Promise<RebuildResult>;
  rebuilding: boolean;
}

const RebuildContext = createContext<RebuildContextValue | null>(null);

const POLL_INTERVAL_MS = 3_000;

export function RebuildProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<RebuildStatus>({ rebuilding: false, startedAt: null, groupId: '' });
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/disk-index?action=status");
      const data = await res.json();
      if (mountedRef.current) {
        setStatus({
          rebuilding: Boolean(data?.rebuilding),
          startedAt: data?.startedAt ?? null,
          groupId: data?.groupId ?? '',
        });
      }
    } catch {
      // ignore network errors
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetchStatus();
    timerRef.current = setInterval(fetchStatus, POLL_INTERVAL_MS);
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [fetchStatus]);

  const triggerRebuild = useCallback(async (full = false, groupId?: string) => {
    setStatus({ rebuilding: true, startedAt: Date.now(), groupId: groupId ?? '' });
    try {
      // The route has always accepted a group; only the button never sent one,
      // so a secondary disk could not be reindexed from the interface at all.
      const groupParam = groupId ? `&groupId=${encodeURIComponent(groupId)}` : "";
      const url = `/api/disk-index?action=rebuild${full ? "&full=true" : ""}${groupParam}`;
      const res = await fetch(url, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to rebuild index");
      return { ok: true, buckets: data.buckets };
    } finally {
      fetchStatus();
    }
  }, [fetchStatus]);

  return (
    <RebuildContext.Provider value={{ status, triggerRebuild, rebuilding: status.rebuilding }}>
      {children}
    </RebuildContext.Provider>
  );
}

export function useRebuild() {
  const ctx = useContext(RebuildContext);
  if (!ctx) throw new Error("useRebuild must be used within RebuildProvider");
  return ctx;
}