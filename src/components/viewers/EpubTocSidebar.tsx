'use client';

import type { TocItem } from '@/hooks/useEpubBook';

interface EpubTocSidebarProps {
  toc: TocItem[];
  darkMode: boolean;
  onChapter: (href: string) => void;
}

interface TocRow {
  key: string;
  item: TocItem;
  depth: number;
}

/**
 * The whole tree as one list, each entry with its nesting depth. Flat rather
 * than recursive components so the list stays a single run of buttons.
 */
function flattenToc(items: TocItem[], depth = 0, parentKey = ''): TocRow[] {
  return items.flatMap((item, index) => {
    const key = `${parentKey}${index}`;
    const row: TocRow = { key, item, depth };
    return item.subitems !== undefined && item.subitems.length > 0
      ? [row, ...flattenToc(item.subitems, depth + 1, `${key}.`)]
      : [row];
  });
}

export default function EpubTocSidebar({ toc, darkMode, onChapter }: EpubTocSidebarProps) {
  if (toc.length === 0) return null;
  const rows = flattenToc(toc);
  return (
    <nav
      aria-label="Оглавление"
      style={{
        position: 'absolute',
        top: '52px', left: 0,
        width: '300px',
        maxHeight: 'calc(100% - 52px - 60px)',
        background: darkMode ? '#1f2937' : '#ffffff',
        borderRight: `1px solid ${darkMode ? '#374151' : '#e5e7eb'}`,
        overflowY: 'auto',
        zIndex: 10,
        boxShadow: '2px 0 8px rgba(0,0,0,0.1)',
      }}
    >
      <div style={{ padding: '16px' }}>
        <h3 style={{ margin: '0 0 12px 0', fontSize: '16px', color: darkMode ? '#f9fafb' : '#111827' }}>
          Оглавление
        </h3>
        {rows.map(({ key, item, depth }) => (
          <button
            key={key}
            onClick={() => onChapter(item.href)}
            style={{
              display: 'block', width: '100%',
              // Indentation is the cue for nesting. Capped so a deep tree still
              // leaves room for the label in a 300px panel.
              padding: `${depth > 0 ? 6 : 8}px 12px ${depth > 0 ? 6 : 8}px ${12 + Math.min(depth, 4) * 16}px`,
              margin: depth > 0 ? '2px 0' : '4px 0',
              background: 'transparent', border: 'none', borderRadius: '6px',
              textAlign: 'left', cursor: 'pointer',
              color: darkMode ? (depth > 0 ? '#9ca3af' : '#d1d5db') : (depth > 0 ? '#4b5563' : '#374151'),
              fontSize: depth > 0 ? '13px' : '14px', transition: 'background 0.2s',
            }}
            onMouseEnter={e => e.currentTarget.style.background = darkMode ? '#374151' : '#f3f4f6'}
            onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
          >
            {item.label}
          </button>
        ))}
      </div>
    </nav>
  );
}
