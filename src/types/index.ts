export interface DriveItem {
  id: number;
  type: 'file' | 'folder';
  name?: string;
  filename?: string;
  path: string;
  size?: number;
  date: number;
  mimeType?: string;
  description?: string;
  author?: string;
  year?: number;
  coverUrl?: string;
  category?: string;
  isBroken?: boolean;
  chunkIds?: number[];
  isChunked?: boolean;
}

export interface FileMetadata {
  type: 'file' | 'folder';
  filename?: string;
  name?: string;
  path: string;
  description?: string;
  author?: string;
  year?: number;
  coverUrl?: string;
  category?: string;
  isBroken?: boolean;
  uploadId?: string;
  originalFilename?: string;
  originalSize?: number;
  mimeType?: string;
  chunkIndex?: number;
  totalChunks?: number;
}

export interface UploadProgress {
  current: number;
  total: number;
  filename: string;
  speed?: number;
  eta?: number;
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  message: string;
  duration?: number;
}

// ePub types
export interface EpubBook {
  loaded: {
    navigation: Promise<any>;
    metadata: Promise<any>;
  };
  locations: {
    generate: (chars: number) => Promise<string[]>;
    load: (locations: string) => void;
    save: () => string;
    currentLocation: () => { start: { cfi: string } };
    length?: number;
    percentageFromCfi?: (cfi: string) => number;
  };
  ready: Promise<void>;
  renderTo: (element: HTMLElement, options: any) => any;
  rendition?: EpubRendition;
  destroy: () => void;
}

export interface EpubRendition {
  display: (target?: string) => Promise<void>;
  next: () => Promise<void>;
  prev: () => Promise<void>;
  on: (event: string, callback: (...args: any[]) => void) => void;
  off: (event: string, callback: (...args: any[]) => void) => void;
  themes: {
    default: (styles: Record<string, string>) => void;
    fontSize: (size: string) => void;
  };
}

export interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}
