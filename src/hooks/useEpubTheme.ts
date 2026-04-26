'use client';

import { useEffect } from 'react';

export type EpubTheme = 'light' | 'sepia' | 'dark';

export const EPUB_THEMES: Record<EpubTheme, object> = {
  light: { body: { color: '#000', background: '#fff' }, a: { color: '#3b82f6' } },
  sepia: { body: { color: '#5b4636', background: '#f4ecd8' }, a: { color: '#8b6914' } },
  dark:  { body: { color: '#d1d5db', background: '#1f2937' }, a: { color: '#60a5fa' } },
};

export function useEpubTheme(rendition: any, theme: EpubTheme, fontSize: number) {
  useEffect(() => {
    if (!rendition) return;
    try {
      rendition.themes.register('custom', EPUB_THEMES[theme]);
      rendition.themes.select('custom');
      rendition.themes.fontSize(`${fontSize}%`);
    } catch {}
  }, [rendition, theme, fontSize]);
}
