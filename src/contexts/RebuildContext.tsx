"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

interface RebuildStatus {
  rebuilding: boolean;
  startedAt: number | null;
}

interface RebuildResult {
  ok: boolean;
  buckets?: number;
}

interface RebuildContextValue {
  status: RebuildStatus;
  triggerRebuild: (full?: boolean) => Promise<RebuildResult>;
  rebuilding: boolean;
}

const RebuildContext = createContext<RebuildContextValue | null>(null);

const POLL_INTERVAL_MS = 3_000;

export function RebuildProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<RebuildStatus>({ rebuilding: false, startedAt: null });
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

  const triggerRebuild = useCallback(async (full = false) => {
    setStatus({ rebuilding: true, startedAt: Date.now() });
    try {
      const url = `/api/disk-index?action=rebuild${full ? "&full=true" : ""}`;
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