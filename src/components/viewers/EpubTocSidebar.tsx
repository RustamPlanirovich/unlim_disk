'use client';

import type { TocItem } from '@/hooks/useEpubBook';

interface EpubTocSidebarProps {
  toc: TocItem[];
  darkMode: boolean;
  onChapter: (href: string) => void;
}

export default function EpubTocSidebar({ toc, darkMode, onChapter }: EpubTocSidebarProps) {
  if (toc.length === 0) return null;
  return (
    <div style={{
      position: 'absolute',
      top: '52px', left: 0,
      width: '300px',
      maxHeight: 'calc(100% - 52px - 60px)',
      background: darkMode ? '#1f2937' : '#ffffff',
      borderRight: `1px solid ${darkMode ? '#374151' : '#e5e7eb'}`,
      overflowY: 'auto',
      zIndex: 10,
      boxShadow: '2px 0 8px rgba(0,0,0,0.1)',
    }}>
      <div style={{ padding: '16px' }}>
        <h3 style={{ margin: '0 0 12px 0', fontSize: '16px', color: darkMode ? '#f9fafb' : '#111827' }}>
          Table of Contents
        </h3>
        {toc.map((chapter, idx) => (
          <button
            key={idx}
            onClick={() => onChapter(chapter.href)}
            style={{
              display: 'block', width: '100%',
              padding: '8px 12px', margin: '4px 0',
              background: 'transparent', border: 'none', borderRadius: '6px',
              textAlign: 'left', cursor: 'pointer',
              color: darkMode ? '#d1d5db' : '#374151',
              fontSize: '14px', transition: 'background 0.2s',
            }}
            onMouseEnter={e => e.currentTarget.style.background = darkMode ? '#374151' : '#f3f4f6'}
            onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
          >
            {chapter.label}
          </button>
        ))}
      </div>
    </div>
  );
}
