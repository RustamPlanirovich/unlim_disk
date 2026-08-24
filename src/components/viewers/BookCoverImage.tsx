"use client";

import { useEffect, useState } from 'react';
import { fetchCover } from '@/lib/coverQueue';

/**
 * A cover fetched from /api/extract-cover as a plain image, for any format:
 * the server renders page one for PDF and DjVu, so the browser no longer needs
 * pdfjs to show a card.
 */
interface BookCoverImageProps {
  url: string;
  className?: string | undefined;
  onError?: (() => void) | undefined;
}

export default function BookCoverImage({ url, className, onError }: BookCoverImageProps) {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    fetchCover(url, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result) {
        setCoverUrl(result);
        setLoading(false);
      } else {
        setError(true);
        setLoading(false);
        onError?.();
      }
    });

    return () => { controller.abort(); };
  }, [url, onError]);

  if (error) {
    return null;
  }

  return (
    <>
      {loading && (
        <div style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#888'
        }}>
          Loading...
        </div>
      )}
      {coverUrl && (
        <img
          src={coverUrl}
          className={className}
          alt="Book cover"
          style={{ display: loading ? 'none' : 'block', width: '100%', height: 'auto' }}
          onError={() => {
            setError(true);
            setLoading(false);
            onError?.();
          }}
        />
      )}
    </>
  );
}
