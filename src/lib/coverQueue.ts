// Global cover fetch/render queue with concurrency limit and cache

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

// Max 3 concurrent epub cover fetches
const fetchQueue = makeQueue(3);
const fetchCache = new Map<string, Promise<string | null>>();

export function fetchCover(url: string, signal?: AbortSignal): Promise<string | null> {
  if (fetchCache.has(url)) return fetchCache.get(url)!;

  const promise = fetchQueue.enqueue(async () => {
    try {
      const res = await fetch(url, {
        ...(signal ? { signal } : {}),
        credentials: 'include',
      });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) return null;
      return URL.createObjectURL(blob);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        fetchCache.delete(url);
      }
      return null;
    }
  });

  fetchCache.set(url, promise);
  return promise;
}

// Max 2 concurrent pdf renders (pdfjs is heavy)
const pdfQueue = makeQueue(2);
const pdfCache = new Map<string, Promise<HTMLCanvasElement | null>>();

export function renderPdfCover(url: string, signal?: AbortSignal): Promise<HTMLCanvasElement | null> {
  if (pdfCache.has(url)) return pdfCache.get(url)!;

  const promise = pdfQueue.enqueue(async () => {
    try {
      if (signal?.aborted) return null;
      const pdfjsLib = await import('pdfjs-dist');
      pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';
      const loadingTask = pdfjsLib.getDocument({ url, withCredentials: true });
      signal?.addEventListener('abort', () => loadingTask.destroy());
      const pdf = await loadingTask.promise;
      if (signal?.aborted) return null;
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement('canvas');
      canvas.height = viewport.height;
      canvas.width = viewport.width;
      const ctx = canvas.getContext('2d')!;
      await page.render({ canvas: canvas, canvasContext: ctx, viewport }).promise;
      return canvas;
    } catch (e) {
      if (signal?.aborted) pdfCache.delete(url);
      return null;
    }
  });

  pdfCache.set(url, promise);
  return promise;
}
