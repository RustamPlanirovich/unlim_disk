export function uploadWithProgress(
  url: string,
  formData: FormData,
  onProgress: (loaded: number, total: number) => void,
  options: { signal?: AbortSignal } = {}
): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const abortError = () => new DOMException("Upload canceled", "AbortError");
    const cleanup = () => {
      if (options.signal) {
        options.signal.removeEventListener("abort", handleAbort);
      }
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const handleAbort = () => {
      xhr.abort();
      settle(() => reject(abortError()));
    };

    if (options.signal?.aborted) {
      reject(abortError());
      return;
    }

    options.signal?.addEventListener("abort", handleAbort, { once: true });

    xhr.open("POST", url);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded, event.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let body: unknown;
        try {
          body = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
        } catch {
          body = undefined;
        }
        settle(() => resolve(body));
      } else {
        let msg = `Upload failed with status ${xhr.status}`;
        try {
          const body = JSON.parse(xhr.responseText);
          if (body?.error) msg = body.error;
        } catch {}
        settle(() => reject(new Error(msg)));
      }
    };

    xhr.onerror = () => settle(() => reject(new Error("Network Error")));
    xhr.ontimeout = () => settle(() => reject(new Error("Network Error")));
    xhr.onabort = () => settle(() => reject(abortError()));

    xhr.send(formData);
  });
}
