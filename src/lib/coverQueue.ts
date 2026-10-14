// Global cover fetch queue with a concurrency limit and a bounded cache.

function makeQueue(concurrency: number) {
  const queue: Array<() => void> = [];
  let active = 0;

  function next() {
    if (active >= concurrency || queue.length === 0) return;
    active++;
    queue.shift()!();
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve) => {
      queue.push(async () => {
        try { resolve(await task()); }
        finally { active--; next(); }
      });
      next();
    });
  }

  return { enqueue };
}

// Max 3 concurrent cover fetches
const fetchQueue = makeQueue(3);

/**
 * Object URLs kept for covers already fetched. Each pins its image in memory
 * until revoked, so the cache is bounded and the oldest are let go — a long
 * scroll through a large library used to hold every cover it had ever shown.
 */
const MAX_CACHED_COVERS = 300;

interface CoverEntry {
  promise: Promise<string | null>;
  /** Cards currently waiting for this cover. */
  subscribers: number;
}

const entries = new Map<string, CoverEntry>();
const loaded = new Map<string, string>();

function remember(url: string, objectUrl: string): void {
  loaded.set(url, objectUrl);
  while (loaded.size > MAX_CACHED_COVERS) {
    const [oldestUrl, oldestObjectUrl] = loaded.entries().next().value as [string, string];
    loaded.delete(oldestUrl);
    entries.delete(oldestUrl);
    URL.revokeObjectURL(oldestObjectUrl);
  }
}

/**
 * The cover at `url` as an object URL, or null when there is none.
 *
 * One request per URL is shared by every card that asks, so it must not belong
 * to any one of them: it used to run on the first caller's AbortSignal, and when
 * that card re-rendered and aborted, every card sharing the promise got null
 * and showed no cover. `signal` now only withdraws this caller; a request whose
 * callers have all gone before it starts is skipped. Only covers are cached —
 * a failure is asked again next time rather than remembered for the session.
 */
export function fetchCover(url: string, signal?: AbortSignal): Promise<string | null> {
  const ready = loaded.get(url);
  if (ready !== undefined) return Promise.resolve(ready);

  let entry = entries.get(url);
  if (!entry) {
    const created: CoverEntry = { subscribers: 0, promise: Promise.resolve(null) };
    created.promise = fetchQueue.enqueue(async () => {
      if (created.subscribers === 0) {
        entries.delete(url);
        return null;
      }
      try {
        const res = await fetch(url, { credentials: 'include' });
        if (!res.ok) return null;
        const blob = await res.blob();
        if (!blob.type.startsWith('image/')) return null;
        const objectUrl = URL.createObjectURL(blob);
        remember(url, objectUrl);
        return objectUrl;
      } catch {
        return null;
      } finally {
        if (!loaded.has(url)) entries.delete(url);
      }
    });
    entries.set(url, created);
    entry = created;
  }

  const current = entry;
  current.subscribers++;
  signal?.addEventListener('abort', () => { current.subscribers--; }, { once: true });
  return current.promise;
}
