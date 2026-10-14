"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";

interface RebuildStatus {
  rebuilding: boolean;
  startedAt: number | null;
  /** Which disk is being rebuilt (or was, when interrupted); empty otherwise. */
  groupId: string;
  /**
   * A rebuild died half way: the disk's index is partial, and its snapshot
   * uploads are held back until the rebuild is resumed.
   */
  interrupted: boolean;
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

/** While a rebuild runs: often enough for the banner to feel live. */
const ACTIVE_POLL_MS = 3_000;
/** Otherwise: enough to notice a rebuild started elsewhere, or one that died. */
const IDLE_POLL_MS = 60_000;

const IDLE_STATUS: RebuildStatus = { rebuilding: false, startedAt: null, groupId: '', interrupted: false };

function toStatus(data: unknown): RebuildStatus {
  if (typeof data !== 'object' || data === null) return IDLE_STATUS;
  const raw = data as Record<string, unknown>;
  return {
    rebuilding: raw['rebuilding'] === true,
    startedAt: typeof raw['startedAt'] === 'number' ? raw['startedAt'] : null,
    groupId: typeof raw['groupId'] === 'string' ? raw['groupId'] : '',
    interrupted: raw['rebuilding'] !== true && raw['interrupted'] === true,
  };
}

function sameStatus(a: RebuildStatus, b: RebuildStatus): boolean {
  return a.rebuilding === b.rebuilding
    && a.startedAt === b.startedAt
    && a.groupId === b.groupId
    && a.interrupted === b.interrupted;
}

/**
 * Whether a rebuild of the disk index is running, for the banner on every page.
 *
 * This used to poll every 3 s, on every page, for every visitor, forever, and
 * replace the status object each time — re-rendering everything under the
 * provider with nothing changed. Rebuilds are an admin's business, so only an
 * admin's session asks; it asks every 3 s only while a rebuild runs and once a
 * minute otherwise, not at all from a hidden tab, and an unchanged answer keeps
 * the same object.
 */
export function RebuildProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [isAdmin, setIsAdmin] = useState(false);
  const [status, setStatus] = useState<RebuildStatus>(IDLE_STATUS);
  // Set while this tab's own rebuild request is out: the server may not have
  // registered the run yet, and an early "not rebuilding" must not switch the
  // banner off under the button that just started it.
  const ownRequestRef = useRef(false);
  const fetchSeqRef = useRef(0);

  const fetchStatus = useCallback(async (): Promise<RebuildStatus | null> => {
    const seq = ++fetchSeqRef.current;
    try {
      const res = await fetch("/api/disk-index?action=status", { cache: "no-store" });
      if (!res.ok) return null;
      const next = toStatus(await res.json());
      // An older answer overtaken by a newer request says nothing new.
      if (seq !== fetchSeqRef.current) return next;
      if (!ownRequestRef.current || next.rebuilding) {
        setStatus(prev => (sameStatus(prev, next) ? prev : next));
      }
      return next;
    } catch {
      return null;
    }
  }, []);

  // Polls immediately and restarts the schedule. Replaced by the poller below
  // while one runs; without one (not known to be an admin yet) it only asks once.
  const pollNowRef = useRef<() => void>(() => { void fetchStatus(); });

  // Who is looking. Asked again on navigation until the answer is "admin":
  // signing in happens on /setup and moves on without a reload.
  useEffect(() => {
    if (isAdmin) return;
    let cancelled = false;
    fetch("/api/auth")
      .then(res => res.json())
      .then((data: { authenticated?: boolean; role?: string }) => {
        if (!cancelled && data.authenticated === true && data.role === "admin") setIsAdmin(true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [pathname, isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;

    const poll = async () => {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      const next = await fetchStatus();
      if (cancelled) return;
      if (next !== null) running = next.rebuilding;
      // A hidden tab stops here; becoming visible starts it again.
      if (document.visibilityState !== "visible") return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { void poll(); }, running || ownRequestRef.current ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void poll();
    };

    pollNowRef.current = () => { void poll(); };
    void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      pollNowRef.current = () => { void fetchStatus(); };
    };
  }, [isAdmin, fetchStatus]);

  const triggerRebuild = useCallback(async (full = false, groupId?: string) => {
    ownRequestRef.current = true;
    setStatus({ rebuilding: true, startedAt: Date.now(), groupId: groupId ?? '', interrupted: false });
    // Switches the poller to the fast pace for the run.
    pollNowRef.current();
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
      ownRequestRef.current = false;
      pollNowRef.current();
    }
  }, []);

  const value = useMemo<RebuildContextValue>(
    () => ({ status, triggerRebuild, rebuilding: status.rebuilding }),
    [status, triggerRebuild],
  );

  return (
    <RebuildContext.Provider value={value}>
      {children}
    </RebuildContext.Provider>
  );
}

export function useRebuild() {
  const ctx = useContext(RebuildContext);
  if (!ctx) throw new Error("useRebuild must be used within RebuildProvider");
  return ctx;
}
