"use client";

import { useEffect, useRef, useState } from 'react';
import ePub from 'epubjs';

export default function EpubViewer({ url }: { url: string }) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const [book, setBook] = useState<any>(null);
  const [rendition, setRendition] = useState<any>(null);

  useEffect(() => {
    if (!viewerRef.current || !url) return;

    // Initialize epubjs book
    const newBook = ePub(url);
    setBook(newBook);

    const newRendition = newBook.renderTo(viewerRef.current, {
      width: '100%',
      height: '100%',
      spread: 'none',
    });

    newRendition.display();
    setRendition(newRendition);

    return () => {
      newBook.destroy();
    };
  }, [url]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div 
        ref={viewerRef} 
        style={{ flexGrow: 1, backgroundColor: 'white', color: 'black', borderRadius: '8px', overflow: 'hidden' }}
      />
      <div style={{ display: 'flex', justifyContent: 'center', gap: '20px', padding: '16px' }}>
        <button 
          onClick={() => rendition?.prev()} 
          style={{ padding: '8px 16px', borderRadius: '4px', background: '#3b82f6', color: 'white' }}
        >
          Previous Page
        </button>
        <button 
          onClick={() => rendition?.next()}
          style={{ padding: '8px 16px', borderRadius: '4px', background: '#3b82f6', color: 'white' }}
        >
          Next Page
        </button>
      </div>
    </div>
  );
}
