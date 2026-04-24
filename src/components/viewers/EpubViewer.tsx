"use client";

import dynamic from 'next/dynamic';

const EpubViewerComponent = dynamic(
  () => import('./EpubViewerCore'),
  {
    ssr: false,
    loading: () => (
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        fontSize: '16px',
        color: '#666'
      }}>
        Loading EPUB reader...
      </div>
    )
  }
);

interface EpubViewerProps {
  url: string;
  darkMode?: boolean;
}

export default function EpubViewer(props: EpubViewerProps) {
  return <EpubViewerComponent {...props} />;
}
