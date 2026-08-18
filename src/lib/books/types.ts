export interface BookItem {
  id: number;
  type: 'file';
  filename: string;
  size?: number;
  date: number;
  mimeType: string;
  path: string;
  description?: string;
  author?: string;
  year?: string;
  coverUrl?: string;
  category?: string;
  tags?: string[];
  isBroken?: boolean;
  isChunked?: boolean;
  chunkIds?: number[];
  uploadId?: string;
  chunkIndex?: number;
  totalChunks?: number;
}

export interface UploadProgressState {
  current: number;
  total: number;
  filename: string;
  progressPercent?: number;
  loadedBytes?: number;
  totalBytes?: number;
  speedBps?: number;
  timeRemainingSec?: number;
}

export const BOOK_MIME_TYPES = [
  'application/epub+zip',
  'application/pdf',
  'application/x-mobipocket-ebook',
  'application/x-fictionbuilder',
  'application/x-fictionbook+xml',
  'application/x-djvu',
  'image/vnd.djvu',
  'image/vnd-djvu',
];

export const BOOK_EXTENSIONS = ['epub', 'pdf', 'mobi', 'azw', 'azw3', 'fb2', 'djvu', 'djv', 'cbz', 'cbr'];

/**
 * Library-wide counters for the header line and the category sidebar. Computed
 * by SQLite (see `getBookFacets`) rather than by counting a full client-side
 * list, so they no longer depend on the browser holding every book.
 */
export interface BookFacets {
  /** Books in the group, ignoring the current category and search. */
  total: number;
  totalSize: number;
  authorCount: number;
  /** Book count per category id; a blank category counts as `uncategorized`. */
  categories: Record<string, number>;
}

export interface BookCategory {
  id: string;
  name: string;
  icon: string;
  color: string;
}

export const CATEGORIES: BookCategory[] = [
  { id: 'all', name: 'All Books', icon: '📚', color: '#60a5fa' },
  { id: 'uncategorized', name: 'Uncategorized', icon: '📁', color: '#9ca3af' },
  { id: 'classics', name: 'Classics', icon: '📜', color: '#f59e0b' },
  { id: 'novels', name: 'Novels', icon: '📖', color: '#10b981' },
  { id: 'fantasy', name: 'Fantasy', icon: '🧙', color: '#8b5cf6' },
  { id: 'mystery', name: 'Mystery & Thriller', icon: '🔍', color: '#ef4444' },
  { id: 'romance', name: 'Romance', icon: '❤️', color: '#ec4899' },
  { id: 'scifi', name: 'Science Fiction', icon: '🚀', color: '#06b6d4' },
  { id: 'business', name: 'Business', icon: '💼', color: '#f97316' },
  { id: 'science', name: 'Science', icon: '🔬', color: '#14b8a6' },
  { id: 'history', name: 'History', icon: '🏛️', color: '#a855f7' },
  { id: 'biography', name: 'Biography', icon: '👤', color: '#84cc16' },
  { id: 'selfhelp', name: 'Self-Help', icon: '🌟', color: '#eab308' },
  { id: 'philosophy', name: 'Philosophy', icon: '🤔', color: '#6366f1' },
  { id: 'poetry', name: 'Poetry', icon: '✒️', color: '#d946ef' },
  { id: 'education', name: 'Education', icon: '🎓', color: '#0ea5e9' },
  { id: 'technology', name: 'Technology', icon: '💻', color: '#06b6d4' },
  { id: 'other', name: 'Other', icon: '📦', color: '#64748b' },
];
