'use client';

import { useEffect, useState } from 'react';
import type Epub from 'epubjs';
import type { Book, Location as EpubLocation, NavItem, Rendition } from 'epubjs';

type EpubFactory = typeof Epub;

export interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

/**
 * Where the reader is, counted in the book's generated locations. Both numbers
 * are in the same unit, so "current of total" reads as a real position.
 */
export interface EpubPosition {
  current: number;
  total: number;
}

interface UseEpubBookOptions {
  url: string;
  viewerRef: React.RefObject<HTMLDivElement | null>;
}

/** Characters per generated location: the granularity of the position counter. */
export const EPUB_LOCATION_CHARS = 1024;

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

/**
 * The navigation tree as the sidebar needs it. Nested entries are kept: books
 * with parts and chapters put most of their contents one level down, and
 * dropping that level left only the part titles.
 */
function toTocItems(items: NavItem[]): TocItem[] {
  return items.map(item => {
    const entry: TocItem = { label: item.label.trim(), href: item.href };
    if (item.subitems !== undefined && item.subitems.length > 0) {
      entry.subitems = toTocItems(item.subitems);
    }
    return entry;
  });
}

/**
 * Keys typed into a field are text, not page turns. Duck-typed on purpose:
 * events from the book iframe carry elements from another realm, for which
 * `instanceof HTMLElement` is false.
 */
function isEditableTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object' || !('tagName' in target)) return false;
  const element = target as HTMLElement;
  const tag = element.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable;
}

export function useEpubBook({ url, viewerRef }: UseEpubBookOptions) {
  const [book, setBook] = useState<Book | null>(null);
  const [rendition, setRendition] = useState<Rendition | null>(null);
  const [loading, setLoading] = useState(true);
  const [locationsReady, setLocationsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [position, setPosition] = useState<EpubPosition | null>(null);

  useEffect(() => {
    if (!viewerRef.current || !url) return;

    let mounted = true;
    let bookInstance: Book | null = null;
    let renditionInstance: Rendition | null = null;
    // Arrow keys turn pages only once the on-screen buttons are enabled, so the
    // keyboard and the buttons never disagree about whether the book is ready.
    let navReady = false;
    // The last place the reader landed. The first page is shown before the
    // locations exist, so that relocation is kept and converted once they do.
    let lastCfi: string | null = null;

    const updatePosition = () => {
      if (!mounted || bookInstance === null || lastCfi === null) return;
      const count = bookInstance.locations.length();
      if (count === 0) return;
      // The typings say `locationFromCfi` returns a Location; at runtime it is
      // the index into the generated locations, or -1 before they exist.
      const index: unknown = bookInstance.locations.locationFromCfi(lastCfi);
      if (typeof index !== 'number' || index < 0) return;
      setPosition({ current: Math.min(index, count - 1) + 1, total: count });
    };

    const handleRelocated = (location: EpubLocation | undefined) => {
      const cfi = location?.start?.cfi;
      if (typeof cfi !== 'string') return;
      lastCfi = cfi;
      updatePosition();
    };

    // One handler for both sources. A key pressed while focus is inside the
    // book's iframe never reaches this document, and one pressed out here never
    // reaches the iframe, so each press is handled exactly once.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!navReady || renditionInstance === null) return;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (isEditableTarget(event.target)) return;
      if (event.key === 'ArrowLeft') void renditionInstance.prev();
      else if (event.key === 'ArrowRight') void renditionInstance.next();
    };

    // Registered up front rather than after the slow locations pass, so an
    // unmount during loading still finds it and removes it.
    document.addEventListener('keydown', handleKeyDown);

    async function loadBook() {
      try {
        setLoading(true);
        setError(null);

        const ePubModule = await import('epubjs');
        const ePub = resolveEpubFactory(ePubModule) as EpubFactory | undefined;
        if (!ePub) {
          throw new Error('EPUB reader library did not expose a usable factory');
        }

        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) throw new Error('Failed to fetch EPUB file');

        const blob = await response.blob();
        const arrayBuffer = await blob.arrayBuffer();

        if (!mounted || viewerRef.current === null) return;

        const nextBook = ePub(arrayBuffer, { openAs: 'binary' });
        bookInstance = nextBook;
        await nextBook.ready;

        if (!mounted || viewerRef.current === null) return;

        const nextRendition = nextBook.renderTo(viewerRef.current, {
          width: '100%',
          height: '100%',
          spread: 'none',
        });
        renditionInstance = nextRendition;
        // Before `display()`, so the first page's relocation is not missed.
        nextRendition.on('relocated', handleRelocated);
        // epubjs re-emits the iframe's DOM events on the rendition.
        nextRendition.on('keydown', handleKeyDown);

        await nextRendition.display();

        if (!mounted) return;

        setBook(nextBook);
        setRendition(nextRendition);
        setLoading(false);

        try {
          const navigation = await nextBook.loaded.navigation;
          if (mounted && Array.isArray(navigation.toc)) {
            setToc(toTocItems(navigation.toc));
          }
        } catch {}

        try {
          await nextBook.locations.generate(EPUB_LOCATION_CHARS);
          updatePosition();
        } catch {}

        if (!mounted) return;
        navReady = true;
        setLocationsReady(true);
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
      document.removeEventListener('keydown', handleKeyDown);
      try {
        renditionInstance?.off('keydown', handleKeyDown);
        renditionInstance?.off('relocated', handleRelocated);
      } catch {}
      try { renditionInstance?.destroy(); } catch {}
      try { bookInstance?.destroy(); } catch {}
    };
  }, [url]);

  return { book, rendition, loading, locationsReady, error, toc, position };
}
