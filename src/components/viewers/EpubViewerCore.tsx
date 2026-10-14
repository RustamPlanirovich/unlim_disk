"use client";

import { useRef, useState } from 'react';
import { useEpubBook } from '@/hooks/useEpubBook';
import { useEpubTheme, type EpubTheme } from '@/hooks/useEpubTheme';
import EpubToolbar from './EpubToolbar';
import EpubTocSidebar from './EpubTocSidebar';

interface EpubViewerProps {
  url: string;
  darkMode?: boolean;
}

export default function EpubViewerCore({ url, darkMode = false }: EpubViewerProps) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const [fontSize, setFontSize] = useState(100);
  const [theme, setTheme] = useState<EpubTheme>('light');
  const [showToc, setShowToc] = useState(false);

  const { rendition, loading, locationsReady, error, toc, currentPage, totalPages } =
    useEpubBook({ url, viewerRef });

  useEpubTheme(rendition, theme, fontSize);

  const goToChapter = (href: string) => {
    rendition?.display(href);
    setShowToc(false);
  };

  if (error) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#ef4444' }}>
        <div style={{ fontSize: '18px', marginBottom: '8px' }}>Не удалось открыть EPUB</div>
        <div style={{ fontSize: '14px', opacity: 0.7 }}>{error}</div>
      </div>
    );
  }

  const navDisabled = loading || !rendition || !locationsReady;
  const btnStyle = (disabled: boolean) => ({
    padding: '8px 20px', borderRadius: '8px', border: 'none',
    background: '#3b82f6', color: 'white',
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontWeight: 500, fontSize: '14px', opacity: disabled ? 0.5 : 1,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      {loading && (
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: theme === 'dark' ? '#1f2937' : theme === 'sepia' ? '#f4ecd8' : '#fff',
          zIndex: 100,
        }}>
          <div style={{ textAlign: 'center', color: theme === 'dark' ? '#d1d5db' : '#374151' }}>
            <div style={{ fontSize: '18px', marginBottom: '8px' }}>Загрузка EPUB…</div>
            <div style={{ fontSize: '14px', opacity: 0.7 }}>Подождите</div>
          </div>
        </div>
      )}

      <EpubToolbar
        loading={loading}
        darkMode={darkMode}
        showToc={showToc}
        onToggleToc={() => setShowToc(v => !v)}
        fontSize={fontSize}
        onFontSize={setFontSize}
        theme={theme}
        onTheme={setTheme}
        currentPage={currentPage}
        totalPages={totalPages}
      />

      {showToc && (
        <EpubTocSidebar toc={toc} darkMode={darkMode} onChapter={goToChapter} />
      )}

      <div
        ref={viewerRef}
        style={{
          flexGrow: 1,
          backgroundColor: theme === 'dark' ? '#1f2937' : theme === 'sepia' ? '#f4ecd8' : '#fff',
          color: theme === 'dark' ? '#d1d5db' : theme === 'sepia' ? '#5b4636' : '#000',
          overflow: 'hidden',
        }}
      />

      <div style={{
        display: 'flex', justifyContent: 'center', gap: '16px', padding: '12px',
        background: darkMode ? '#1f2937' : '#f9fafb',
        borderTop: `1px solid ${darkMode ? '#374151' : '#e5e7eb'}`,
      }}>
        <button onClick={() => rendition?.prev()} disabled={navDisabled} style={btnStyle(navDisabled)}>
          ← Previous
        </button>
        <button onClick={() => rendition?.next()} disabled={navDisabled} style={btnStyle(navDisabled)}>
          Next →
        </button>
      </div>
    </div>
  );
}
