"use client";

import { useEffect, useRef, useState } from "react";

interface DjvuViewerProps {
  url: string;
  filename?: string | undefined;
}

type DjvuViewerInstance = {
  render: (element: HTMLElement) => void;
  loadDocumentByUrl: (url: string, config?: unknown) => Promise<void>;
  destroy: () => void;
};

declare global {
  interface Window {
    DjVu?: {
      Viewer: new () => DjvuViewerInstance;
    };
  }
}

const DJVU_LIBRARY_SCRIPT_ID = "djvu_js_lib";
const DJVU_VIEWER_SCRIPT_ID = "djvu_js_viewer";
const DJVU_LIBRARY_SRC = "/djvu/djvu.js";
const DJVU_VIEWER_SRC = "/djvu/djvu_viewer.js";

function loadScript(src: string, id: string): Promise<void> {
  const existingScript = document.getElementById(id) as HTMLScriptElement | null;
  if (existingScript?.dataset["loaded"] === "true") {
    return Promise.resolve();
  }

  if (existingScript) {
    return new Promise((resolve, reject) => {
      existingScript.addEventListener("load", () => resolve(), { once: true });
      existingScript.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
    });
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.id = id;
    script.src = src;
    script.async = true;
    script.onload = () => {
      script.dataset["loaded"] = "true";
      resolve();
    };
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

export default function DjvuViewer({ url, filename }: DjvuViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<DjvuViewerInstance | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError(null);

    async function initViewer() {
      try {
        await loadScript(DJVU_LIBRARY_SRC, DJVU_LIBRARY_SCRIPT_ID);
        await loadScript(DJVU_VIEWER_SRC, DJVU_VIEWER_SCRIPT_ID);

        if (disposed || !containerRef.current) return;
        if (!window.DjVu?.Viewer) {
          throw new Error("DjVu viewer is unavailable");
        }

        viewerRef.current?.destroy();
        const viewer = new window.DjVu.Viewer();
        viewerRef.current = viewer;
        viewer.render(containerRef.current);

        await viewer.loadDocumentByUrl(url, {
          name: filename,
          viewMode: "continuous",
          theme: "dark",
          uiOptions: {
            hideFullPageSwitch: true,
            hideOpenAndCloseButtons: true,
            hideSaveButton: true,
          },
        });

        if (!disposed) setLoading(false);
      } catch (err) {
        console.error("[DjvuViewer] Error loading DjVu:", err);
        if (!disposed) {
          setError(err instanceof Error ? err.message : "Failed to load DjVu");
          setLoading(false);
        }
      }
    }

    initViewer();

    return () => {
      disposed = true;
      viewerRef.current?.destroy();
      viewerRef.current = null;
    };
  }, [url, filename]);

  if (error) {
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", color: "white", padding: 20 }}>
        <p style={{ color: "#ef4444", marginBottom: 10 }}>Не удалось открыть DjVu</p>
        <p style={{ color: "#888", fontSize: 14 }}>{error}</p>
      </div>
    );
  }

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", background: "#1a1a1a" }}>
      {loading && (
        <div style={{ position: "absolute", inset: 0, zIndex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "white", background: "#1a1a1a" }}>
          Загрузка DjVu…
        </div>
      )}
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
    </div>
  );
}
