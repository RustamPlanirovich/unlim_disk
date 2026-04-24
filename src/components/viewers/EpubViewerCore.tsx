"use client";

import { useEffect, useRef, useState } from 'react';

interface EpubViewerProps {
  url: string;
  darkMode?: boolean;
}

interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

export default function EpubViewerCore({ url, darkMode = false }: EpubViewerProps) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const [book, setBook] = useState<any>(null);
  const [rendition, setRendition] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [locationsReady, setLocationsReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(100);
  const [theme, setTheme] = useState<'light' | 'sepia' | 'dark'>('light');
  const [toc, setToc] = useState<TocItem[]>([]);
  const [showToc, setShowToc] = useState(false);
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

        // Dynamically import epubjs
        const ePubModule = await import('epubjs');
        const ePub = ePubModule.default;

        // Fetch EPUB as blob
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error('Failed to fetch EPUB file');
        }

        const blob = await response.blob();
        const arrayBuffer = await blob.arrayBuffer();

        if (!mounted || !viewerRef.current) return;

        // Create book instance
        bookInstance = ePub(arrayBuffer);

        // Wait for book to be ready
        await bookInstance.ready;

        if (!mounted || !viewerRef.current) return;

        // Create rendition
        renditionInstance = bookInstance.renderTo(viewerRef.current, {
          width: '100%',
          height: '100%',
          spread: 'none',
        });

        // Display first page
        await renditionInstance.display();

        if (!mounted) return;

        // Set state
        setBook(bookInstance);
        setRendition(renditionInstance);
        setLoading(false);

        // Load TOC
        try {
          const navigation = await bookInstance.loaded.navigation;
          if (navigation && navigation.toc && mounted) {
            setToc(navigation.toc.slice(0, 50));
          }
        } catch (err) {
          console.error('Failed to load TOC:', err);
        }

        // Handle page changes
        renditionInstance.on('relocated', (location: any) => {
          if (!mounted) return;

          const currentLocation = renditionInstance.currentLocation();
          if (currentLocation && currentLocation.start && bookInstance.locations && bookInstance.locations.total) {
            try {
              const percentage = bookInstance.locations.percentageFromCfi(currentLocation.start.cfi);
              if (percentage !== undefined && percentage !== null) {
                setCurrentPage(Math.floor(percentage * 100) + 1);
              }
            } catch (err) {
              console.error('Error calculating page:', err);
            }
          }
        });

        // Generate locations for pagination
        try {
          if (bookInstance.locations) {
            await bookInstance.locations.generate(1024);
            if (mounted && bookInstance.locations.total) {
              setTotalPages(bookInstance.locations.total);
            }
          }
          setLocationsReady(true);
        } catch (err) {
          console.error('Failed to generate locations:', err);
          setLocationsReady(true); // Allow navigation even if locations fail
        }

        // Keyboard navigation
        keydownHandler = (e: KeyboardEvent) => {
          if (e.key === 'ArrowLeft' && renditionInstance) {
            renditionInstance.prev();
          } else if (e.key === 'ArrowRight' && renditionInstance) {
            renditionInstance.next();
          }
        };

        document.addEventListener('keydown', keydownHandler);

      } catch (err) {
        console.error('Error loading EPUB:', err);
        if (mounted) {
          setError(err instanceof Error ? err.message : 'Failed to load EPUB');
          setLoading(false);
        }
      }
    }

    loadBook();

    return () => {
      mounted = false;

      if (keydownHandler) {
        document.removeEventListener('keydown', keydownHandler);
      }

      if (renditionInstance) {
        try {
          renditionInstance.destroy();
        } catch (e) {
          console.error('Error destroying rendition:', e);
        }
      }

      if (bookInstance) {
        try {
          bookInstance.destroy();
        } catch (e) {
          console.error('Error destroying book:', e);
        }
      }
    };
  }, [url]);

  // Apply theme and font size
  useEffect(() => {
    if (!rendition) return;

    try {
      const themes = {
        light: { body: { color: '#000', background: '#fff' }, a: { color: '#3b82f6' } },
        sepia: { body: { color: '#5b4636', background: '#f4ecd8' }, a: { color: '#8b6914' } },
        dark: { body: { color: '#d1d5db', background: '#1f2937' }, a: { color: '#60a5fa' } },
      };

      rendition.themes.register('custom', themes[theme]);
      rendition.themes.select('custom');
      rendition.themes.fontSize(`${fontSize}%`);
    } catch (err) {
      console.error('Error applying theme:', err);
    }
  }, [rendition, theme, fontSize]);

  const goToChapter = (href: string) => {
    if (rendition) {
      rendition.display(href);
      setShowToc(false);
    }
  };

  const handlePrev = () => {
    if (rendition) {
      rendition.prev();
    }
  };

  const handleNext = () => {
    if (rendition) {
      rendition.next();
    }
  };

  if (error) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        color: '#ef4444'
      }}>
        <div style={{ fontSize: '18px', marginBottom: '8px' }}>Failed to load EPUB</div>
        <div style={{ fontSize: '14px', opacity: 0.7 }}>{error}</div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      {/* Loading indicator */}
      {loading && (
        <div style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: theme === 'dark' ? '#1f2937' : theme === 'sepia' ? '#f4ecd8' : '#fff',
          zIndex: 100
        }}>
          <div style={{ textAlign: 'center', color: theme === 'dark' ? '#d1d5db' : '#374151' }}>
            <div style={{ fontSize: '18px', marginBottom: '8px' }}>Loading EPUB...</div>
            <div style={{ fontSize: '14px', opacity: 0.7 }}>Please wait</div>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '8px 16px',
        background: darkMode ? '#1f2937' : '#f9fafb',
        borderBottom: `1px solid ${darkMode ? '#374151' : '#e5e7eb'}`,
        gap: '12px',
        flexWrap: 'wrap'
      }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            onClick={() => setShowToc(!showToc)}
            disabled={loading}
            style={{
              padding: '6px 12px',
              borderRadius: '6px',
              border: 'none',
              background: darkMode ? '#374151' : '#e5e7eb',
              color: darkMode ? '#f9fafb' : '#111827',
              cursor: loading ? 'not-allowed' : 'pointer',
              fontSize: '14px',
              opacity: loading ? 0.5 : 1
            }}
          >
            ☰ Contents
          </button>

          <select
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            disabled={loading}
            style={{
              padding: '6px 12px',
              borderRadius: '6px',
              border: 'none',
              background: darkMode ? '#374151' : '#e5e7eb',
              color: darkMode ? '#f9fafb' : '#111827',
              cursor: loading ? 'not-allowed' : 'pointer',
              fontSize: '14px',
              opacity: loading ? 0.5 : 1
            }}
          >
            <option value={80}>Small</option>
            <option value={100}>Normal</option>
            <option value={120}>Large</option>
            <option value={140}>Extra Large</option>
          </select>
        </div>

        <div style={{ display: 'flex', gap: '4px' }}>
          {(['light', 'sepia', 'dark'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTheme(t)}
              disabled={loading}
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '6px',
                border: theme === t ? '2px solid #3b82f6' : '2px solid transparent',
                background: t === 'light' ? '#fff' : t === 'sepia' ? '#f4ecd8' : '#1f2937',
                cursor: loading ? 'not-allowed' : 'pointer',
                boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                opacity: loading ? 0.5 : 1
              }}
              title={`${t.charAt(0).toUpperCase() + t.slice(1)} theme`}
            />
          ))}
        </div>

        <div style={{
          fontSize: '14px',
          color: darkMode ? '#9ca3af' : '#6b7280',
          minWidth: '100px',
          textAlign: 'center'
        }}>
          {totalPages > 0 ? `Page ${currentPage} of ${totalPages}` : `Location ${currentPage}`}
        </div>
      </div>

      {/* TOC Sidebar */}
      {showToc && toc.length > 0 && (
        <div style={{
          position: 'absolute',
          top: '52px',
          left: 0,
          width: '300px',
          maxHeight: 'calc(100% - 52px - 60px)',
          background: darkMode ? '#1f2937' : '#ffffff',
          borderRight: `1px solid ${darkMode ? '#374151' : '#e5e7eb'}`,
          overflowY: 'auto',
          zIndex: 10,
          boxShadow: '2px 0 8px rgba(0,0,0,0.1)'
        }}>
          <div style={{ padding: '16px' }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: '16px', color: darkMode ? '#f9fafb' : '#111827' }}>
              Table of Contents
            </h3>
            {toc.map((chapter, idx) => (
              <button
                key={idx}
                onClick={() => goToChapter(chapter.href)}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: '8px 12px',
                  margin: '4px 0',
                  background: 'transparent',
                  border: 'none',
                  borderRadius: '6px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  color: darkMode ? '#d1d5db' : '#374151',
                  fontSize: '14px',
                  transition: 'background 0.2s'
                }}
                onMouseEnter={(e) => e.currentTarget.style.background = darkMode ? '#374151' : '#f3f4f6'}
                onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
              >
                {chapter.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Reader */}
      <div
        ref={viewerRef}
        style={{
          flexGrow: 1,
          backgroundColor: theme === 'dark' ? '#1f2937' : theme === 'sepia' ? '#f4ecd8' : '#fff',
          color: theme === 'dark' ? '#d1d5db' : theme === 'sepia' ? '#5b4636' : '#000',
          overflow: 'hidden'
        }}
      />

      {/* Navigation */}
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        gap: '16px',
        padding: '12px',
        background: darkMode ? '#1f2937' : '#f9fafb',
        borderTop: `1px solid ${darkMode ? '#374151' : '#e5e7eb'}`
      }}>
        <button
          onClick={handlePrev}
          disabled={loading || !rendition || !locationsReady}
          style={{
            padding: '8px 20px',
            borderRadius: '8px',
            border: 'none',
            background: '#3b82f6',
            color: 'white',
            cursor: (loading || !rendition || !locationsReady) ? 'not-allowed' : 'pointer',
            fontWeight: 500,
            fontSize: '14px',
            opacity: (loading || !rendition || !locationsReady) ? 0.5 : 1
          }}
        >
          ← Previous
        </button>
        <button
          onClick={handleNext}
          disabled={loading || !rendition || !locationsReady}
          style={{
            padding: '8px 20px',
            borderRadius: '8px',
            border: 'none',
            background: '#3b82f6',
            color: 'white',
            cursor: (loading || !rendition || !locationsReady) ? 'not-allowed' : 'pointer',
            fontWeight: 500,
            fontSize: '14px',
            opacity: (loading || !rendition || !locationsReady) ? 0.5 : 1
          }}
        >
          Next →
        </button>
      </div>
    </div>
  );
}
