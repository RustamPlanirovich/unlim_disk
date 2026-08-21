export interface BookItem {
  id: number;
  /** Which disk the book is on; see DriveItem.groupId. */
  groupId?: string;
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
  { id: 'all', name: 'Все книги', icon: '📚', color: '#60a5fa' },
  { id: 'uncategorized', name: 'Без категории', icon: '📁', color: '#9ca3af' },
  { id: 'classics', name: 'Классика', icon: '📜', color: '#f59e0b' },
  { id: 'novels', name: 'Романы', icon: '📖', color: '#10b981' },
  { id: 'fantasy', name: 'Фэнтези', icon: '🧙', color: '#8b5cf6' },
  { id: 'mystery', name: 'Детективы и триллеры', icon: '🔍', color: '#ef4444' },
  { id: 'romance', name: 'Любовные романы', icon: '❤️', color: '#ec4899' },
  { id: 'scifi', name: 'Научная фантастика', icon: '🚀', color: '#06b6d4' },
  { id: 'business', name: 'Бизнес', icon: '💼', color: '#f97316' },
  { id: 'science', name: 'Наука', icon: '🔬', color: '#14b8a6' },
  { id: 'history', name: 'История', icon: '🏛️', color: '#a855f7' },
  { id: 'biography', name: 'Биографии', icon: '👤', color: '#84cc16' },
  { id: 'selfhelp', name: 'Саморазвитие', icon: '🌟', color: '#eab308' },
  { id: 'philosophy', name: 'Философия', icon: '🤔', color: '#6366f1' },
  { id: 'poetry', name: 'Поэзия', icon: '✒️', color: '#d946ef' },
  { id: 'education', name: 'Образование', icon: '🎓', color: '#0ea5e9' },
  { id: 'technology', name: 'Технологии', icon: '💻', color: '#06b6d4' },
  { id: 'other', name: 'Другое', icon: '📦', color: '#64748b' },
];
