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
        const pdfjsLib = await import('pdfjs-dist');

        // Use local worker from public directory
        pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf/pdf.worker.min.mjs';

        const loadingTask = pdfjsLib.getDocument(url);
        const pdf = await loadingTask.promise;

        if (!mounted) return;

        const page = await pdf.getPage(1);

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
          canvas: canvas,
        };

        await page.render(renderContext).promise;

        if (mounted) {
          setLoading(false);
        }
      } catch (err) {
        console.error('PDF rendering error:', err);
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
