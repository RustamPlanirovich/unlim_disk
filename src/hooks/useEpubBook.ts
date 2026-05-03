'use client';

import { useEffect, useState } from 'react';

export interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

interface UseEpubBookOptions {
  url: string;
  viewerRef: React.RefObject<HTMLDivElement | null>;
}

function resolveEpubFactory(module: any) {
  const candidates = [
    module?.default,
    module?.default?.default,
    module?.module?.exports,
    module?.['module.exports'],
    module,
  ];

  return candidates.find(candidate => typeof candidate === 'function');
}

export function useEpubBook({ url, viewerRef }: UseEpubBookOptions) {
  const [book, setBook] = useState<any>(null);
  const [rendition, setRendition] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [locationsReady, setLocationsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);

  useEffect(() => {
    if (!viewerRef.current || !url) return;

    let mounted = true;
    let bookInstance: any = null;
    let renditionInstance: any = null;
    let keydownHandler: ((e: KeyboardEvent) => void) | null = null;

    async function loadBook() {
      try {
        setLoading(true);
        setError(null);

        const ePubModule = await import('epubjs');
        const ePub = resolveEpubFactory(ePubModule);
        if (!ePub) {
          throw new Error('EPUB reader library did not expose a usable factory');
        }

        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) throw new Error('Failed to fetch EPUB file');

        const blob = await response.blob();
        const arrayBuffer = await blob.arrayBuffer();

        if (!mounted || !viewerRef.current) return;

        bookInstance = ePub(arrayBuffer, { openAs: 'binary' });
        await bookInstance.ready;

        if (!mounted || !viewerRef.current) return;

        renditionInstance = bookInstance.renderTo(viewerRef.current, {
          width: '100%',
          height: '100%',
          spread: 'none',
        });

        await renditionInstance.display();

        if (!mounted) return;

        setBook(bookInstance);
        setRendition(renditionInstance);
        setLoading(false);

        try {
          const navigation = await bookInstance.loaded.navigation;
          if (navigation && navigation.toc && mounted) {
            setToc(navigation.toc.slice(0, 50));
          }
        } catch {}

        renditionInstance.on('relocated', () => {
          if (!mounted) return;
          const currentLocation = renditionInstance.currentLocation();
          if (currentLocation?.start && bookInstance.locations?.total) {
            try {
              const pct = bookInstance.locations.percentageFromCfi(currentLocation.start.cfi);
              if (pct !== undefined && pct !== null) setCurrentPage(Math.floor(pct * 100) + 1);
            } catch {}
          }
        });

        try {
          if (bookInstance.locations) {
            await bookInstance.locations.generate(1024);
            if (mounted && bookInstance.locations.total) setTotalPages(bookInstance.locations.total);
          }
          setLocationsReady(true);
        } catch {
          setLocationsReady(true);
        }

        keydownHandler = (e: KeyboardEvent) => {
          if (e.key === 'ArrowLeft') renditionInstance?.prev();
          else if (e.key === 'ArrowRight') renditionInstance?.next();
        };
        document.addEventListener('keydown', keydownHandler);
      } catch (err) {
        if (mounted) {
          setError(err instanceof Error ? err.message : 'Failed to load EPUB');
          setLoading(false);
        }
      }
    }

    loadBook();

    return () => {
      mounted = false;
      if (keydownHandler) document.removeEventListener('keydown', keydownHandler);
      try { renditionInstance?.destroy(); } catch {}
      try { bookInstance?.destroy(); } catch {}
    };
  }, [url]);

  return { book, rendition, loading, locationsReady, error, toc, currentPage, totalPages };
}
