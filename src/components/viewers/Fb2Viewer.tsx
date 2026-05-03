'use client';

import { useEffect, useMemo, useState } from 'react';

interface Fb2ViewerProps {
  url: string;
}

interface ParsedFb2 {
  title: string;
  author: string;
  sections: string[];
}

function textFromElement(element: Element | null): string {
  return element?.textContent?.replace(/\s+/g, ' ').trim() || '';
}

function parseFb2(xmlText: string): ParsedFb2 {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) throw new Error('Invalid FB2 XML');

  const titleInfo = doc.querySelector('description title-info');
  const title = textFromElement(titleInfo?.querySelector('book-title') || null);
  const author = Array.from(titleInfo?.querySelectorAll('author') || [])
    .map(authorNode => {
      const firstName = textFromElement(authorNode.querySelector('first-name'));
      const middleName = textFromElement(authorNode.querySelector('middle-name'));
      const lastName = textFromElement(authorNode.querySelector('last-name'));
      const nickname = textFromElement(authorNode.querySelector('nickname'));
      return [firstName, middleName, lastName].filter(Boolean).join(' ') || nickname;
    })
    .filter(Boolean)
    .join(', ');

  const body = doc.querySelector('body');
  const sectionNodes = body ? Array.from(body.querySelectorAll('section')) : [];
  const sourceNodes = sectionNodes.length > 0 ? sectionNodes : body ? [body] : [];
  const sections = sourceNodes
    .map(section => {
      const titleText = textFromElement(section.querySelector(':scope > title'));
      const paragraphs = Array.from(section.querySelectorAll(':scope > p, :scope > poem stanza v, :scope > cite p'))
        .map(node => textFromElement(node))
        .filter(Boolean);
      return [titleText, ...paragraphs].filter(Boolean).join('\n\n');
    })
    .filter(Boolean);

  return {
    title,
    author,
    sections: sections.length > 0 ? sections : [doc.documentElement.textContent?.replace(/\s+/g, ' ').trim() || ''],
  };
}

function parsePlainText(value: string): ParsedFb2 {
  return {
    title: '',
    author: '',
    sections: [value.replace(/\s+/g, ' ').trim()],
  };
}

function decodeArrayBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const head = new TextDecoder('ascii').decode(bytes.slice(0, 512));
  const encoding = head.match(/encoding=["']([^"']+)["']/i)?.[1]?.toLowerCase();
  if (encoding && encoding !== 'utf-8' && encoding !== 'utf8') {
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {}
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export default function Fb2Viewer({ url }: Fb2ViewerProps) {
  const [content, setContent] = useState<ParsedFb2 | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;

    async function loadFb2() {
      setError('');
      setContent(null);
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Failed to load FB2: ${response.status}`);
        const text = decodeArrayBuffer(await response.arrayBuffer());
        const parsed = parseFb2(text);
        if (!cancelled) setContent(parsed);
      } catch (err) {
        try {
          const response = await fetch(url);
          const text = response.ok ? decodeArrayBuffer(await response.arrayBuffer()) : '';
          if (!cancelled && text) setContent(parsePlainText(text));
          else if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load FB2');
        } catch {
          if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load FB2');
        }
      }
    }

    loadFb2();
    return () => {
      cancelled = true;
    };
  }, [url]);

  const visibleSections = useMemo(() => content?.sections.filter(Boolean) || [], [content]);

  if (error) {
    return <div style={{ padding: 24, color: 'var(--md-sys-color-error)' }}>{error}</div>;
  }

  if (!content) {
    return <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: 'var(--md-sys-color-on-surface-variant)' }}>Загрузка FB2...</div>;
  }

  return (
    <article style={{ height: '100%', overflow: 'auto', background: 'var(--md-sys-color-surface)', color: 'var(--md-sys-color-on-surface)' }}>
      <div style={{ maxWidth: 820, margin: '0 auto', padding: '32px 24px 56px', lineHeight: 1.7, fontSize: 18 }}>
        {content.title && <h1 style={{ margin: '0 0 8px', fontSize: 32, lineHeight: 1.2 }}>{content.title}</h1>}
        {content.author && <p style={{ margin: '0 0 28px', color: 'var(--md-sys-color-on-surface-variant)' }}>{content.author}</p>}
        {visibleSections.map((section, index) => (
          <section key={index} style={{ marginBottom: 28, whiteSpace: 'pre-wrap' }}>
            {section}
          </section>
        ))}
      </div>
    </article>
  );
}
