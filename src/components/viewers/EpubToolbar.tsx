'use client';

import type { EpubTheme } from '@/hooks/useEpubTheme';
import { EPUB_LOCATION_CHARS, type EpubPosition } from '@/hooks/useEpubBook';

interface EpubToolbarProps {
  loading: boolean;
  darkMode: boolean;
  showToc: boolean;
  onToggleToc: () => void;
  fontSize: number;
  onFontSize: (size: number) => void;
  theme: EpubTheme;
  onTheme: (t: EpubTheme) => void;
  position: EpubPosition | null;
  locationsReady: boolean;
}

export default function EpubToolbar({
  loading, darkMode, showToc, onToggleToc,
  fontSize, onFontSize, theme, onTheme,
  position, locationsReady,
}: EpubToolbarProps) {
  // Locations are text fragments, not printed pages, so the counter says
  // "position" and both numbers come from the same list of locations.
  const positionText = position !== null
    ? `Позиция ${position.current} из ${position.total}`
    : !loading && !locationsReady ? 'Подсчёт позиций…' : '';

  return (
    <div style={{
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: '8px 16px',
      background: darkMode ? '#1f2937' : '#f9fafb',
      borderBottom: `1px solid ${darkMode ? '#374151' : '#e5e7eb'}`,
      gap: '12px',
      flexWrap: 'wrap',
    }}>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <button
          onClick={onToggleToc}
          disabled={loading}
          style={{
            padding: '6px 12px', borderRadius: '6px', border: 'none',
            background: darkMode ? '#374151' : '#e5e7eb',
            color: darkMode ? '#f9fafb' : '#111827',
            cursor: loading ? 'not-allowed' : 'pointer',
            fontSize: '14px', opacity: loading ? 0.5 : 1,
          }}
        >
          ☰ Оглавление
        </button>
        <select
          value={fontSize}
          onChange={e => onFontSize(Number(e.target.value))}
          disabled={loading}
          style={{
            padding: '6px 12px', borderRadius: '6px', border: 'none',
            background: darkMode ? '#374151' : '#e5e7eb',
            color: darkMode ? '#f9fafb' : '#111827',
            cursor: loading ? 'not-allowed' : 'pointer',
            fontSize: '14px', opacity: loading ? 0.5 : 1,
          }}
        >
          <option value={80}>Мелкий</option>
          <option value={100}>Обычный</option>
          <option value={120}>Крупный</option>
          <option value={140}>Очень крупный</option>
        </select>
      </div>

      <div style={{ display: 'flex', gap: '4px' }}>
        {(['light', 'sepia', 'dark'] as const).map(t => (
          <button
            key={t}
            onClick={() => onTheme(t)}
            disabled={loading}
            style={{
              width: '32px', height: '32px', borderRadius: '6px',
              border: theme === t ? '2px solid #3b82f6' : '2px solid transparent',
              background: t === 'light' ? '#fff' : t === 'sepia' ? '#f4ecd8' : '#1f2937',
              cursor: loading ? 'not-allowed' : 'pointer',
              boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
              opacity: loading ? 0.5 : 1,
            }}
            title={`${t.charAt(0).toUpperCase() + t.slice(1)} theme`}
          />
        ))}
      </div>

      <div
        style={{ fontSize: '14px', color: darkMode ? '#9ca3af' : '#6b7280', minWidth: '100px', textAlign: 'center' }}
        title={`Позиция в книге: фрагменты примерно по ${EPUB_LOCATION_CHARS} знаков`}
      >
        {positionText}
      </div>
    </div>
  );
}
