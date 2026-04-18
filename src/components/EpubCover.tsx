"use client";

import { useEffect, useState } from 'react';

interface EpubCoverProps {
  url: string;
  className?: string;
  onError?: () => void;
}

export default function EpubCover({ url, className, onError }: EpubCoverProps) {
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let mounted = true;

    async function loadCover() {
      try {
        const response = await fetch(url);

        if (!response.ok) {
          throw new Error('Failed to load cover');
        }

        const blob = await response.blob();

        if (!mounted) return;

        // Check if it's an image
        if (blob.type.startsWith('image/')) {
          const objectUrl = URL.createObjectURL(blob);
          setCoverUrl(objectUrl);
          setLoading(false);
        } else {
          throw new Error('Not an image');
        }
      } catch (err) {
        console.error('EPUB cover loading error:', err);
        if (mounted) {
          setError(true);
          setLoading(false);
          onError?.();
        }
      }
    }

    loadCover();

    return () => {
      mounted = false;
      if (coverUrl) {
        URL.revokeObjectURL(coverUrl);
      }
    };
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
