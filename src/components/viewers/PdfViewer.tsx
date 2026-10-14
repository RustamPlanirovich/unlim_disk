"use client";

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';

interface PdfViewerProps {
  url: string;
}

export default function PdfViewer({ url }: PdfViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.5);
  const [pdfDoc, setPdfDoc] = useState<any>(null);

  useEffect(() => {
    let mounted = true;
    // Destroyed on unmount: the document and its worker held the whole file,
    // and closing a large scan left all of it behind.
    let loadingTask: { promise: Promise<any>; destroy: () => Promise<void> } | null = null;

    async function loadPdf() {
      try {
        const pdfjsLib = await import('pdfjs-dist');
        pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';

        loadingTask = pdfjsLib.getDocument({ url, withCredentials: true });
        const pdf = await loadingTask.promise;

        if (!mounted) return;

        setPdfDoc(pdf);
        setNumPages(pdf.numPages);
        setLoading(false);
      } catch (err) {
        console.error('[PdfViewer] Error loading PDF:', err);
        if (mounted) {
          setError(err instanceof Error ? err.message : 'Failed to load PDF');
          setLoading(false);
        }
      }
    }

    loadPdf();

    return () => {
      mounted = false;
      void loadingTask?.destroy().catch(() => {});
    };
  }, [url]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;

    let mounted = true;
    // The render in flight, cancelled when the page or zoom changes before it
    // finishes. Two renders on one canvas make pdf.js throw "Cannot use the same
    // canvas during multiple render() operations", which replaced the viewer
    // with an error after a few quick clicks on Next.
    let renderTask: { promise: Promise<void>; cancel: () => void } | null = null;

    async function renderPage() {
      try {
        const page = await pdfDoc.getPage(currentPage);

        if (!mounted || !canvasRef.current) return;

        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');

        if (!context) {
          throw new Error('Could not get canvas context');
        }

        const viewport = page.getViewport({ scale });
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        const renderContext = {
          canvasContext: context,
          viewport: viewport,
        };

        const task = page.render(renderContext);
        renderTask = task;
        await task.promise;
      } catch (err) {
        if (err instanceof Error && err.name === 'RenderingCancelledException') return;
        console.error('[PdfViewer] Error rendering page:', err);
        if (mounted) {
          setError(err instanceof Error ? err.message : 'Failed to render page');
        }
      }
    }

    renderPage();

    return () => {
      mounted = false;
      renderTask?.cancel();
    };
  }, [pdfDoc, currentPage, scale]);

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'white' }}>
        Загрузка PDF…
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'white', padding: '20px' }}>
        <p style={{ color: '#ef4444', marginBottom: '10px' }}>Не удалось открыть PDF</p>
        <p style={{ color: '#888', fontSize: '14px' }}>{error}</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#1a1a1a' }}>
      {/* Controls */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '10px',
        padding: '10px',
        background: '#2a2a2a',
        borderBottom: '1px solid #3a3a3a'
      }}>
        <button
          onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
          disabled={currentPage <= 1}
          style={{
            padding: '8px 12px',
            background: currentPage <= 1 ? '#333' : '#444',
            border: 'none',
            borderRadius: '4px',
            color: currentPage <= 1 ? '#666' : 'white',
            cursor: currentPage <= 1 ? 'not-allowed' : 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '5px'
          }}
        >
          <ChevronLeft size={16} /> Назад
        </button>

        <span style={{ color: 'white', fontSize: '14px' }}>
          Страница {currentPage} из {numPages}
        </span>

        <button
          onClick={() => setCurrentPage(p => Math.min(numPages, p + 1))}
          disabled={currentPage >= numPages}
          style={{
            padding: '8px 12px',
            background: currentPage >= numPages ? '#333' : '#444',
            border: 'none',
            borderRadius: '4px',
            color: currentPage >= numPages ? '#666' : 'white',
            cursor: currentPage >= numPages ? 'not-allowed' : 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '5px'
          }}
        >
          Вперёд <ChevronRight size={16} />
        </button>

        <div style={{ width: '1px', height: '24px', background: '#444', margin: '0 10px' }} />

        <button
          onClick={() => setScale(s => Math.max(0.5, s - 0.25))}
          style={{
            padding: '8px',
            background: '#444',
            border: 'none',
            borderRadius: '4px',
            color: 'white',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center'
          }}
          title="Уменьшить" aria-label="Уменьшить"
        >
          <ZoomOut size={16} />
        </button>

        <span style={{ color: 'white', fontSize: '14px', minWidth: '60px', textAlign: 'center' }}>
          {Math.round(scale * 100)}%
        </span>

        <button
          onClick={() => setScale(s => Math.min(3, s + 0.25))}
          style={{
            padding: '8px',
            background: '#444',
            border: 'none',
            borderRadius: '4px',
            color: 'white',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center'
          }}
          title="Увеличить" aria-label="Увеличить"
        >
          <ZoomIn size={16} />
        </button>
      </div>

      {/* Canvas */}
      <div style={{
        flex: 1,
        overflow: 'auto',
        display: 'flex',
        justifyContent: 'center',
        padding: '20px',
        background: '#1a1a1a'
      }}>
        <canvas
          ref={canvasRef}
          style={{
            maxWidth: '100%',
            height: 'fit-content',
            boxShadow: '0 4px 6px rgba(0, 0, 0, 0.3)'
          }}
        />
      </div>
    </div>
  );
}
