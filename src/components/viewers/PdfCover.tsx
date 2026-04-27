"use client";

import { useEffect, useRef, useState } from 'react';
import { renderPdfCover } from '@/lib/coverQueue';

interface PdfCoverProps {
  url: string;
  className?: string | undefined;
  onError?: (() => void) | undefined;
}

export default function PdfCover({ url, className, onError }: PdfCoverProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    renderPdfCover(url, controller.signal).then(offscreen => {
      if (controller.signal.aborted) return;
      if (!offscreen || !canvasRef.current) {
        setError(true);
        setLoading(false);
        onError?.();
        return;
      }
      const canvas = canvasRef.current;
      canvas.width = offscreen.width;
      canvas.height = offscreen.height;
      canvas.getContext('2d')!.drawImage(offscreen, 0, 0);
      setLoading(false);
    });

    return () => { controller.abort(); };
  }, [url, onError]);

  if (error) return null;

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
