"use client";

import { useEffect, useRef, useState } from 'react';

interface PdfCoverProps {
  url: string;
  className?: string;
  onError?: () => void;
}

export default function PdfCover({ url, className, onError }: PdfCoverProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let mounted = true;

    async function renderPdf() {
      try {
        console.log('[PdfCover] Loading PDF from:', url);
        const pdfjsLib = await import('pdfjs-dist');

        // Use local worker from public directory
        pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';

        console.log('[PdfCover] Creating loading task...');
        const loadingTask = pdfjsLib.getDocument(url);

        loadingTask.onProgress = (progress: any) => {
          console.log('[PdfCover] Loading progress:', progress.loaded, '/', progress.total);
        };

        console.log('[PdfCover] Waiting for PDF...');
        const pdf = await loadingTask.promise;
        console.log('[PdfCover] PDF loaded, pages:', pdf.numPages);

        if (!mounted) return;

        console.log('[PdfCover] Getting first page...');
        const page = await pdf.getPage(1);
        console.log('[PdfCover] Page loaded');

        if (!mounted || !canvasRef.current) return;

        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');

        if (!context) {
          throw new Error('Could not get canvas context');
        }

        const viewport = page.getViewport({ scale: 1.5 });
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        const renderContext = {
          canvasContext: context,
          viewport: viewport,
        };

        console.log('[PdfCover] Rendering page...');
        await page.render(renderContext).promise;
        console.log('[PdfCover] Page rendered successfully');

        if (mounted) {
          setLoading(false);
        }
      } catch (err) {
        console.error('[PdfCover] PDF rendering error:', err);
        if (err instanceof Error) {
          console.error('[PdfCover] Error message:', err.message);
          console.error('[PdfCover] Error stack:', err.stack);
        }
        if (mounted) {
          setError(true);
          setLoading(false);
          onError?.();
        }
      }
    }

    renderPdf();

    return () => {
      mounted = false;
    };
  }, [url, onError]);

  if (error) {
    return null;
  }

  return (
    <>
      {loading && <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Loading...</div>}
      <canvas
        ref={canvasRef}
        className={className}
        style={{ display: loading ? 'none' : 'block', width: '100%', height: 'auto' }}
      />
    </>
  );
}
