"use client";

import { useEffect, useRef, useState } from 'react';
import ePub from 'epubjs';
import type { TocItem } from '@/types';

interface EpubViewerProps {
  url: string;
  darkMode?: boolean;
}

export default function EpubViewer({ url, darkMode = false }: EpubViewerProps) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const [book, setBook] = useState<any>(null);
  const [rendition, setRendition] = useState<any>(null);
  const [location, setLocation] = useState<string | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [fontSize, setFontSize] = useState(100);
  const [theme, setTheme] = useState<'light' | 'sepia' | 'dark'>('light');
  const [toc, setToc] = useState<TocItem[]>([]);
  const [showToc, setShowToc] = useState(false);

  useEffect(() => {
    if (!viewerRef.current || !url) return;

    // Initialize epubjs book
    const newBook = ePub(url);
    setBook(newBook);

    const newRendition = newBook.renderTo(viewerRef.current, {
      width: '100%',
      height: '100%',
      spread: 'none',
      manager: 'default',
    });

    // Get TOC once book is ready
    newBook.loaded.navigation.then((nav: any) => {
      if (nav && nav.toc) {
        setToc(nav.toc.slice(0, 50));
      }
    }).catch((err: Error) => {
      console.error('Failed to load TOC:', err);
    });

    // Get location changes
    const handleRelocated = (loc: any) => {
      setLocation(loc.start?.cfi || null);
      const currentLoc = newRendition.currentLocation?.() as any;
      if (currentLoc && currentLoc.start && newBook.locations) {
        const percentage = newBook.locations.percentageFromCfi?.(currentLoc.start.cfi);
        if (percentage !== undefined) {
          setCurrentPage(Math.floor(percentage * 100) + 1);
        }
      }
    };

    newRendition.on('relocated', handleRelocated);

    // Get total pages estimate
    newBook.ready.then(() => {
      return newBook.locations.generate(1024);
    }).then(() => {
      const locations = newBook.locations;
      if (locations && locations.length) {
        setTotalPages(locations.length);
      }
    }).catch((err: Error) => {
      console.error('Failed to generate locations:', err);
    });

    newRendition.display();
    setRendition(newRendition);

    return () => {
      newRendition.off('relocated', handleRelocated);
      newBook.destroy();
    };
  }, [url]);

  // Apply theme and font
  useEffect(() => {
    if (!rendition) return;

    const themes = {
      light: { body: { color: '#000', background: '#fff' }, a: { color: '#3b82f6' } },
      sepia: { body: { color: '#5b4636', background: '#f4ecd8' }, a: { color: '#8b6914' } },
      dark: { body: { color: '#d1d5db', background: '#1f2937' }, a: { color: '#60a5fa' } },
    };

    rendition.themes.register('custom', themes[theme]);
    rendition.themes.select('custom');
    rendition.themes.fontSize(`${fontSize}%`);
  }, [rendition, theme, fontSize]);

  const goToChapter = (href: string) => {
    if (rendition) {
      rendition.display(href);
      setShowToc(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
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
            style={{ 
              padding: '6px 12px', 
              borderRadius: '6px', 
              border: 'none',
              background: darkMode ? '#374151' : '#e5e7eb', 
              color: darkMode ? '#f9fafb' : '#111827',
              cursor: 'pointer',
              fontSize: '14px'
            }}
          >
            ☰ Contents
          </button>
          
          <select
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            style={{
              padding: '6px 12px',
              borderRadius: '6px',
              border: 'none',
              background: darkMode ? '#374151' : '#e5e7eb',
              color: darkMode ? '#f9fafb' : '#111827',
              cursor: 'pointer',
              fontSize: '14px'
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
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '6px',
                border: theme === t ? '2px solid #3b82f6' : '2px solid transparent',
                background: t === 'light' ? '#fff' : t === 'sepia' ? '#f4ecd8' : '#1f2937',
                cursor: 'pointer',
                boxShadow: '0 1px 3px rgba(0,0,0,0.2)'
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
          onClick={() => rendition?.prev()}
          style={{ 
            padding: '8px 20px', 
            borderRadius: '8px', 
            border: 'none',
            background: '#3b82f6', 
            color: 'white',
            cursor: 'pointer',
            fontWeight: 500,
            fontSize: '14px'
          }}
        >
          ← Previous
        </button>
        <button
          onClick={() => rendition?.next()}
          style={{ 
            padding: '8px 20px', 
            borderRadius: '8px', 
            border: 'none',
            background: '#3b82f6', 
            color: 'white',
            cursor: 'pointer',
            fontWeight: 500,
            fontSize: '14px'
          }}
        >
          Next →
        </button>
      </div>
    </div>
  );
}
