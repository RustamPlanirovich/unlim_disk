"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import styles from "./page.module.css";
import {
  BookOpen,
  Upload,
  Search,
  LayoutGrid,
  List,
  Download,
  Trash2,
  Info,
  X,
  Edit2,
  FileArchive,
  HardDrive,
  ChevronLeft,
  ChevronRight as ChevronRightIcon,
  BookMarked,
  Calendar,
  User,
  SortAsc,
  SortDesc,
  Plus,
  Tag,
  FolderOpen,
  Menu
} from "lucide-react";
import PdfCover from "@/components/PdfCover";
import EpubCover from "@/components/EpubCover";
import ThemeToggle from "@/components/ThemeToggle";

// Dynamically import EpubViewer to avoid SSR issues
const EpubViewer = dynamic(() => import("@/components/EpubViewer"), {
  ssr: false,
  loading: () => <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>Loading reader...</div>
});

const PdfViewer = dynamic(() => import("@/components/PdfViewer"), {
  ssr: false,
  loading: () => <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'white' }}>Loading PDF viewer...</div>
});

const uploadWithProgress = (url: string, formData: FormData, onProgress: (loaded: number, total: number) => void) => {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded, event.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Upload failed with status ${xhr.status}`));
      }
    };

    xhr.onerror = () => reject(new Error("Network Error"));

    xhr.send(formData);
  });
};

interface BookItem {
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
  uploadId?: string;
  chunkIndex?: number;
  totalChunks?: number;
}

interface UploadProgressState {
  current: number;
  total: number;
  filename: string;
  progressPercent?: number;
  loadedBytes?: number;
  totalBytes?: number;
  speedBps?: number;
  timeRemainingSec?: number;
}

const BOOK_MIME_TYPES = [
  'application/epub+zip',
  'application/pdf',
  'application/x-mobipocket-ebook',
  'application/x-fictionbuilder',
];

const BOOK_EXTENSIONS = ['epub', 'pdf', 'mobi', 'azw', 'azw3', 'fb2', 'djvu', 'cbz', 'cbr'];

// Predefined categories
const CATEGORIES = [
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

export default function LibraryPage() {
  const router = useRouter();
  const [books, setBooks] = useState<BookItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<'title' | 'author' | 'year' | 'date' | 'size'>('title');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [showCategories, setShowCategories] = useState(true);
  const [coverSize, setCoverSize] = useState<'small' | 'medium' | 'large'>('medium');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  
  // Modals
  const [bookDetail, setBookDetail] = useState<BookItem | null>(null);
  const [readerContext, setReaderContext] = useState<BookItem | null>(null);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  
  // Forms
  const [metaForm, setMetaForm] = useState({ description: '', author: '', year: '', coverUrl: '', filename: '' });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Assign category to a book and save to Telegram metadata
  const assignCategory = async (bookId: number, category: string) => {
    // Find the book
    const book = books.find(b => b.id === bookId);
    if (!book) return;

    // Determine target path and folder name
    const categoryName = CATEGORIES.find(c => c.id === category)?.name;
    const targetPath = category !== 'uncategorized' && categoryName
      ? `/${categoryName}`
      : '/';

    // Step 1: Create folder if it doesn't exist (check by fetching root and looking for folder)
    if (category !== 'uncategorized' && categoryName) {
      try {
        // Check if folder already exists by fetching root directory
        const checkRes = await fetch(`/api/files?path=/`);
        const checkData = await checkRes.json();

        // Look for existing folder with this name in root
        const folderExists = checkData.items?.some(
          (item: any) => item.type === 'folder' && item.name === categoryName && item.path === '/'
        );

        // Only create folder if it doesn't exist
        if (!folderExists) {
          await fetch("/api/create-folder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: categoryName,
              path: "/"
            }),
          });

          // Wait for Telegram to process
          await new Promise(resolve => setTimeout(resolve, 1500));
        }
      } catch (error) {
        console.error(`Failed to check/create folder for ${category}:`, error);
      }
    }

    // Step 2: Move book to category folder FIRST (before metadata)
    if (targetPath !== book.path) {
      try {
        await fetch("/api/move", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ids: [bookId],
            filename: book.filename,
            newPath: targetPath
          }),
        });

        // Wait for move to complete
        await new Promise(resolve => setTimeout(resolve, 500));
      } catch (error) {
        console.error(`Failed to move book to ${targetPath}:`, error);
      }
    }

    // Step 3: Update category in Telegram metadata LAST (so it's not overwritten)
    try {
      const response = await fetch("/api/metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: [bookId],
          path: targetPath,
          category: category,
          filename: book.filename || '',
          author: book.author || '',
          year: book.year || '',
          description: book.description || '',
          coverUrl: book.coverUrl || ''
        }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to update metadata');
      }
    } catch (error) {
      console.error(`Failed to update category for book ${bookId}:`, error);
    }

    // Update bookDetail state if this book is currently being viewed
    if (bookDetail && bookDetail.id === bookId) {
      setBookDetail({
        ...bookDetail,
        category: category,
        path: targetPath
      });
    }

    // Refresh books to show updated paths and metadata
    await fetchBooks(true);
  };

  // Check if file is a book
  const isBook = useCallback((item: { mimeType?: string; filename?: string }): boolean => {
    if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return true;
    const ext = (item.filename || '').split('.').pop()?.toLowerCase();
    return ext ? BOOK_EXTENSIONS.includes(ext) : false;
  }, []);

  // Format helpers
  const formatSize = (bytes: number) => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatSpeed = (bps: number) => {
    if (!bps || bps === 0) return '0 B/s';
    const k = 1024;
    const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    const i = Math.floor(Math.log(bps) / Math.log(k));
    return parseFloat((bps / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatTime = (seconds: number) => {
    if (!isFinite(seconds) || seconds < 0) return 'calculating...';
    if (seconds < 60) return `${Math.ceil(seconds)}s`;
    const m = Math.floor(seconds / 60);
    const s = Math.ceil(seconds % 60);
    return `${m}m ${s}s`;
  };

  const formatDate = (timestamp: number) => {
    if (!timestamp) return 'Unknown date';
    const date = new Date(timestamp * 1000);
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  // Fetch books from root and all category folders
  const fetchBooks = useCallback(async (bustCache: boolean = false) => {
    setLoading(true);
    try {
      const bustParam = bustCache ? '&bust=true' : '';
      
      // Fetch from root
      const res = await fetch(`/api/files?path=/${bustParam}`);
      if (res.status === 401) {
        router.push('/setup');
        return;
      }
      const data = await res.json();
      
      let allBookItems: BookItem[] = [];
      
      if (data.items) {
        const allItems = data.items as BookItem[];
        const bookItems = allItems.filter(item => item.type === 'file' && isBook(item));
        allBookItems = allBookItems.concat(bookItems);
      }
      
      // Fetch from each category folder
      for (const category of CATEGORIES.filter(c => c.id !== 'all' && c.id !== 'uncategorized').map(c => c.id)) {
        const categoryInfo = CATEGORIES.find(c => c.id === category);
        if (categoryInfo) {
          const folderPath = `/${categoryInfo.name}`;
          try {
            const folderRes = await fetch(`/api/files?path=${encodeURIComponent(folderPath)}${bustParam}`);
            if (folderRes.status === 200) {
              const folderData = await folderRes.json();
              if (folderData.items) {
                const folderItems = folderData.items as BookItem[];
                const folderBooks = folderItems.filter(item => item.type === 'file' && isBook(item));
                allBookItems = allBookItems.concat(folderBooks);
              }
            }
          } catch (err) {
            console.error(`Failed to load books from ${folderPath}:`, err);
          }
        }
      }
      
      setBooks(allBookItems);
    } catch (e) {
      console.error("Failed to load books", e);
    }
    setLoading(false);
  }, [router, isBook]);

  useEffect(() => {
    fetchBooks();
  }, [fetchBooks]);

  // Close viewer on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (readerContext) setReaderContext(null);
        if (bookDetail) setBookDetail(null);
        if (uploadModalOpen) setUploadModalOpen(false);
        if (mobileMenuOpen) setMobileMenuOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [readerContext, bookDetail, uploadModalOpen, mobileMenuOpen]);

  // Search and sort
  const filteredBooks = books.filter(book => {
    // Category filter
    if (selectedCategory !== 'all') {
      const bookCategory = book.category || 'uncategorized';
      if (selectedCategory === 'uncategorized') {
        if (bookCategory !== 'uncategorized') return false;
      } else {
        if (bookCategory !== selectedCategory) return false;
      }
    }
    
    // Search filter
    if (!searchQuery) return true;
    const query = searchQuery.toLowerCase();
    return (
      (book.filename || '').toLowerCase().includes(query) ||
      (book.author || '').toLowerCase().includes(query) ||
      (book.year || '').toLowerCase().includes(query) ||
      (book.description || '').toLowerCase().includes(query)
    );
  }).sort((a, b) => {
    let comparison = 0;
    switch (sortBy) {
      case 'title':
        comparison = (a.filename || '').localeCompare(b.filename || '');
        break;
      case 'author':
        comparison = (a.author || '').localeCompare(b.author || '');
        break;
      case 'year':
        comparison = parseInt(a.year || '0') - parseInt(b.year || '0');
        break;
      case 'date':
        comparison = a.date - b.date;
        break;
      case 'size':
        comparison = (a.size || 0) - (b.size || 0);
        break;
    }
    return sortOrder === 'asc' ? comparison : -comparison;
  });

  // Upload handler
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setUploading(true);
    setUploadModalOpen(true);

    const getDynamicDelay = (size: number) => {
      const baseDelay = 1500;
      const sizeDelay = Math.floor((size / (1024 * 1024)) * 300);
      return Math.min(baseDelay + sizeDelay, 5000);
    };

    const CHUNK_SIZE = 400 * 1024 * 1024;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const fileStartTime = Date.now();
      setUploadProgress({ current: i + 1, total: files.length, filename: file.name });

      const formData = new FormData();
      formData.append("file", file);
      formData.append("path", "/");

      try {
        await uploadWithProgress("/api/upload", formData, (loaded, total) => {
          const elapsedSec = (Date.now() - fileStartTime) / 1000;
          const speedBps = elapsedSec > 0 ? loaded / elapsedSec : 0;
          const timeRemainingSec = speedBps > 0 ? (total - loaded) / speedBps : 0;

          setUploadProgress({
            current: i + 1,
            total: files.length,
            filename: file.name,
            progressPercent: Math.min(100, Math.max(0, (loaded / total) * 100)),
            loadedBytes: loaded,
            totalBytes: total,
            speedBps: speedBps,
            timeRemainingSec: timeRemainingSec
          });
        });

        if (i < files.length - 1) {
          const delay = getDynamicDelay(file.size);
          await new Promise(res => setTimeout(res, delay));
        }
      } catch (err) {
        console.error(`Upload failed for ${file.name}`, err);
      }
    }

    setUploadProgress(null);
    setUploading(false);
    await fetchBooks(true);

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  // Drag and drop
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);

  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current++;
    if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  }, []);

  const handleDrop = useCallback(async (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    
    setIsDragging(false);
    dragCounterRef.current = 0;

    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;

    const syntheticEvent = {
      target: { files }
    } as unknown as React.ChangeEvent<HTMLInputElement>;
    
    await handleFileUpload(syntheticEvent);
  }, [handleFileUpload]);

  useEffect(() => {
    document.addEventListener('dragenter', handleDragEnter);
    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('dragleave', handleDragLeave);
    document.addEventListener('drop', handleDrop);

    return () => {
      document.removeEventListener('dragenter', handleDragEnter);
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('dragleave', handleDragLeave);
      document.removeEventListener('drop', handleDrop);
    };
  }, [handleDragEnter, handleDragOver, handleDragLeave, handleDrop]);

  // Delete book
  const handleDelete = async (book: BookItem) => {
    if (!confirm("Are you sure you want to delete this book?")) return;
    try {
      const idsToDelete = [book.id];
      await fetch("/api/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: idsToDelete }),
      });
      setBooks((prev) => prev.filter((b) => b.id !== book.id));
    } catch (e) {
      console.error("Delete failed", e);
    }
  };

  // Save metadata
  const saveMetadata = async () => {
    if (!bookDetail) return;
    try {
      await fetch("/api/metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ids: [bookDetail.id],
          path: bookDetail.path,
          ...metaForm
        }),
      });
      setBookDetail(null);
      await fetchBooks(true);
    } catch (e) {
      console.error("Metadata save failed", e);
    }
  };

  // Open book detail modal
  const openBookDetail = (book: BookItem) => {
    setBookDetail(book);
    setMetaForm({
      filename: book.filename || '',
      description: book.description || '',
      author: book.author || '',
      year: book.year || '',
      coverUrl: book.coverUrl || '',
    });
  };

  // Open reader
  const openReader = (book: BookItem) => {
    setReaderContext(book);
    setBookDetail(null);
  };

  // Download book
  const handleDownload = (book: BookItem) => {
    const filename = book.filename || 'download';
    const link = document.createElement('a');
    link.href = `/api/stream?id=${book.id}&download=true&filename=${encodeURIComponent(filename)}`;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Get book icon/cover
  // Get book cover/cover container size class
  const getCoverSizeClass = () => {
    switch (coverSize) {
      case 'small': return styles.bookCoverContainerSmall;
      case 'medium': return styles.bookCoverContainerMedium;
      case 'large': return styles.bookCoverContainerLarge;
      default: return styles.bookCoverContainerMedium;
    }
  };

  const getBookCover = (book: BookItem) => {
    if (book.coverUrl) {
      return <img src={book.coverUrl} className={styles.bookCover} alt="Cover" />;
    }

    // If no coverUrl, try to extract cover from file
    if (book.mimeType === 'application/epub+zip') {
      return <EpubCover url={`/api/extract-cover?id=${book.id}`} className={styles.bookCover} onError={() => {
        // Fallback handled by EpubCover component
      }} />;
    }
    if (book.mimeType === 'application/pdf') {
      return <PdfCover url={`/api/extract-cover?id=${book.id}`} className={styles.bookCover} onError={() => {
        // Fallback handled by PdfCover component
      }} />;
    }
    return <BookMarked size={48} />;
  };

  // Stats
  const totalAuthors = new Set(books.filter(b => b.author).map(b => b.author)).size;
  const totalSize = books.reduce((sum, b) => sum + (b.size || 0), 0);
  const booksInCategory = selectedCategory === 'all'
    ? books.length
    : selectedCategory === 'uncategorized'
      ? books.filter(b => !b.category || b.category === 'uncategorized').length
      : books.filter(b => b.category === selectedCategory).length;

  return (
    <div className={styles.container}>
      {/* Mobile Menu Overlay */}
      {mobileMenuOpen && (
        <div className={styles.mobileMenuOverlay} onClick={() => setMobileMenuOpen(false)} />
      )}
      
      {/* Sidebar */}
      <div className={`${styles.sidebar} ${sidebarCollapsed ? styles.sidebarCollapsed : ''} ${mobileMenuOpen ? styles.mobileSidebarOpen : ''}`}>
        {/* Mobile Close Button */}
        <button 
          className={styles.mobileCloseBtn}
          onClick={() => setMobileMenuOpen(false)}
        >
          <X size={24} />
        </button>
        
        <div className={styles.brand}>
          {!sidebarCollapsed && (
            <>
              <BookOpen className={styles.brandIcon} size={24} />
              <span>UnlimiLibrary</span>
            </>
          )}
          {sidebarCollapsed && <BookOpen className={styles.brandIcon} size={24} />}
          <button
            className={styles.collapseBtn}
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <ChevronRightIcon size={18} /> : <ChevronLeft size={18} />}
          </button>
        </div>
        <div className={styles.nav}>
          <Link href="/" className={styles.navItem}>
            <HardDrive size={18} />
            {!sidebarCollapsed && <span>My Drive</span>}
          </Link>
          <Link href="/books" className={`${styles.navItem} ${styles.active}`}>
            <BookOpen size={18} />
            {!sidebarCollapsed && <span>My Library</span>}
          </Link>
        </div>
      </div>

      {/* Category Modal for Mobile */}
      {showCategories && (
        <div className={styles.categoryModalOverlay} onClick={() => setShowCategories(false)}>
          <div className={styles.categoryModal} onClick={e => e.stopPropagation()}>
            <div className={styles.categoryModalHeader}>
              <FolderOpen size={18} />
              <h3>Categories</h3>
              <button
                className={styles.closeBtn}
                onClick={() => setShowCategories(false)}
              >
                <X size={24} />
              </button>
            </div>

            <div className={styles.categoryModalList}>
              {CATEGORIES.map(cat => {
                const count = cat.id === 'all'
                  ? books.length
                  : cat.id === 'uncategorized'
                    ? books.filter(b => !b.category || b.category === 'uncategorized').length
                    : books.filter(b => b.category === cat.id).length;

                if (count === 0 && cat.id !== 'all') return null;

                return (
                  <button
                    key={cat.id}
                    className={`${styles.categoryItem} ${selectedCategory === cat.id ? styles.categoryActive : ''}`}
                    onClick={() => {
                      setSelectedCategory(cat.id);
                      setShowCategories(false);
                    }}
                  >
                    <span className={styles.categoryIcon}>{cat.icon}</span>
                    <span className={styles.categoryName}>{cat.name}</span>
                    <span className={styles.categoryCount} style={{ backgroundColor: cat.color }}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className={`${styles.main} ${sidebarCollapsed ? styles.mainExpanded : ''}`}>
        {/* Category Sidebar - Desktop Only */}
        {!sidebarCollapsed && showCategories && (
          <div className={styles.categorySidebar}>
            <div className={styles.categoryHeader}>
              <FolderOpen size={18} />
              <h3>Categories</h3>
              <button
                className={styles.toggleCategoriesBtn}
                onClick={() => setShowCategories(false)}
                title="Hide categories"
              >
                −
              </button>
            </div>

            <div className={styles.categoryList}>
              {CATEGORIES.map(cat => {
                const count = cat.id === 'all'
                  ? books.length
                  : cat.id === 'uncategorized'
                    ? books.filter(b => !b.category || b.category === 'uncategorized').length
                    : books.filter(b => b.category === cat.id).length;

                if (count === 0 && cat.id !== 'all') return null;

                return (
                  <button
                    key={cat.id}
                    className={`${styles.categoryItem} ${selectedCategory === cat.id ? styles.categoryActive : ''}`}
                    onClick={() => setSelectedCategory(cat.id)}
                  >
                    <span className={styles.categoryIcon}>{cat.icon}</span>
                    <span className={styles.categoryName}>{cat.name}</span>
                    <span className={styles.categoryCount} style={{ backgroundColor: cat.color }}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        
        {/* Main Content Area */}
        <div className={styles.contentWrapper}>
        {/* Header */}
        <div className={styles.header}>
          {/* Mobile Hamburger Menu */}
          <button 
            className={styles.hamburgerBtn}
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            title="Open menu"
          >
            <Menu size={24} />
          </button>
          
          <div className={styles.searchBar}>
            <Search size={18} style={{ marginRight: '8px', opacity: 0.5 }} />
            <input
              type="text"
              placeholder="Search books by title, author, year..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <div className={styles.headerActions}>
            <div className={styles.stats}>
              <BookMarked size={16} /> {booksInCategory} of {books.length} books · <User size={14} /> {totalAuthors} authors · {formatSize(totalSize)}
            </div>
            
            <div className={styles.viewToggle}>
              <button
                className={`${styles.viewBtn} ${viewMode === 'grid' ? styles.active : ''}`}
                onClick={() => setViewMode('grid')}
                title="Grid View"
              ><LayoutGrid size={18} /></button>
              <button
                className={`${styles.viewBtn} ${viewMode === 'list' ? styles.active : ''}`}
                onClick={() => setViewMode('list')}
                title="List View"
              ><List size={18} /></button>
            </div>

            <div className={styles.coverSizeToggle}>
              <button
                className={`${styles.coverSizeBtn} ${coverSize === 'small' ? styles.active : ''}`}
                onClick={() => setCoverSize('small')}
                title="Small covers"
              >S</button>
              <button
                className={`${styles.coverSizeBtn} ${coverSize === 'medium' ? styles.active : ''}`}
                onClick={() => setCoverSize('medium')}
                title="Medium covers"
              >M</button>
              <button
                className={`${styles.coverSizeBtn} ${coverSize === 'large' ? styles.active : ''}`}
                onClick={() => setCoverSize('large')}
                title="Large covers"
              >L</button>
            </div>

            <ThemeToggle />

            {!sidebarCollapsed && (
              <button
                className={styles.showCategoriesBtn}
                onClick={() => setShowCategories(!showCategories)}
                title={showCategories ? 'Hide categories' : 'Show categories'}
              >
                <FolderOpen size={16} />
                <span>Categories</span>
              </button>
            )}

            <div className={styles.sortControls}>
              <select 
                value={`${sortBy}-${sortOrder}`}
                onChange={(e) => {
                  const [by, order] = e.target.value.split('-') as [typeof sortBy, typeof sortOrder];
                  setSortBy(by);
                  setSortOrder(order);
                }}
                className={styles.sortSelect}
              >
                <option value="title-asc">Title A-Z</option>
                <option value="title-desc">Title Z-A</option>
                <option value="author-asc">Author A-Z</option>
                <option value="author-desc">Author Z-A</option>
                <option value="year-desc">Newest First</option>
                <option value="year-asc">Oldest First</option>
                <option value="date-desc">Recently Added</option>
                <option value="date-asc">Oldest Added</option>
                <option value="size-desc">Largest First</option>
                <option value="size-asc">Smallest First</option>
              </select>
            </div>

            <input
              type="file"
              multiple
              accept=".epub,.pdf,.mobi,.azw,.azw3,.fb2,.djvu,.cbz,.cbr"
              ref={fileInputRef}
              onChange={handleFileUpload}
              className={styles.uploadInput}
            />
            <button
              className={styles.uploadBtn}
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
            >
              <Upload size={18} />
              {uploading ? "Uploading..." : "Add Books"}
            </button>
          </div>
        </div>

        {/* Mobile Category Chips */}
        <div className={styles.mobileCategoryChips}>
          {CATEGORIES.map(cat => {
            const count = cat.id === 'all'
              ? books.length
              : cat.id === 'uncategorized'
                ? books.filter(b => !b.category || b.category === 'uncategorized').length
                : books.filter(b => b.category === cat.id).length;
            if (count === 0 && cat.id !== 'all') return null;
            return (
              <button
                key={cat.id}
                className={`${styles.mobileCategoryChip} ${selectedCategory === cat.id ? styles.mobileCategoryChipActive : ''}`}
                onClick={() => setSelectedCategory(cat.id)}
              >
                <span>{cat.icon}</span>
                <span>{cat.name}</span>
                <span className={styles.mobileCategoryChipCount}>{count}</span>
              </button>
            );
          })}
        </div>

        {/* Content Area */}
        <div className={styles.content}>
          {loading ? (
            <div className={styles.loadingState}>Loading your library...</div>
          ) : filteredBooks.length === 0 ? (
            <div className={styles.emptyState}>
              <BookOpen size={64} style={{ opacity: 0.3, marginBottom: '16px', color: 'var(--md-sys-color-primary)' }} />
              <h3>{searchQuery ? "No books found" : "Your library is empty"}</h3>
              <p>{searchQuery ? "Try adjusting your search" : "Upload books to get started"}</p>
              {!searchQuery && (
                <button className={styles.emptyUploadBtn} onClick={() => fileInputRef.current?.click()}>
                  <Plus size={20} />
                  Upload Books
                </button>
              )}
            </div>
          ) : (
            <div className={viewMode === 'grid' ? styles.bookGrid : styles.bookList} data-size={coverSize}>
              {filteredBooks.map((book) => (
                <div
                  key={book.id}
                  className={viewMode === 'grid' ? styles.bookCard : styles.bookListRow}
                >
                  {/* Book Cover/Icon */}
                  <div
                    className={viewMode === 'grid' ? `${styles.bookCoverContainer} ${getCoverSizeClass()}` : styles.bookListCover}
                    onClick={() => openBookDetail(book)}
                  >
                    {getBookCover(book)}
                  </div>

                  {/* Book Info */}
                  <div className={styles.bookInfo}>
                    <div 
                      className={styles.bookTitle}
                      onClick={() => openBookDetail(book)}
                    >
                      {book.filename}
                    </div>
                    {book.author && (
                      <div className={styles.bookAuthor}>
                        <User size={12} /> {book.author} {book.year ? `(${book.year})` : ''}
                      </div>
                    )}
                    {book.description && (
                      <div className={styles.bookDescription}>
                        {book.description.length > 100 ? book.description.substring(0, 100) + '...' : book.description}
                      </div>
                    )}
                    <div className={styles.bookMeta}>
                      <span className={styles.bookSize}>{formatSize(book.size || 0)}</span>
                      <span className={styles.bookDate}>{formatDate(book.date)}</span>
                    </div>
                  </div>

                  {/* Actions */}
                  <div className={styles.actions} onClick={e => e.stopPropagation()}>
                    <button className={styles.actionBtn} onClick={() => openReader(book)} title="Read">
                      <BookOpen size={16} />
                    </button>
                    <button className={styles.actionBtn} onClick={() => handleDownload(book)} title="Download">
                      <Download size={16} />
                    </button>
                    <button className={styles.actionBtn} onClick={() => openBookDetail(book)} title="Details">
                      <Info size={16} />
                    </button>
                    <button className={styles.actionBtn} onClick={() => handleDelete(book)} title="Delete">
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        </div> {/* Close contentWrapper */}
      </div> {/* Close main */}

      {/* Drag and Drop Overlay */}
      {isDragging && !uploading && (
        <div className={styles.dropZoneOverlay} onClick={() => setIsDragging(false)}>
          <div className={styles.dropZoneContent}>
            <Upload size={64} />
            <h2>Drop books here to upload</h2>
            <p>Books will be added to your library</p>
          </div>
        </div>
      )}

      {/* Upload Progress Modal */}
      {uploading && (
        <div className={styles.uploadOverlay}>
          <div className={styles.uploadModal}>
            <h2>Uploading books...</h2>
            {uploadProgress ? (
              <div style={{ marginTop: '16px' }}>
                <p style={{ color: 'var(--md-sys-color-on-surface-variant)', marginBottom: '8px' }}>
                  Uploading book {uploadProgress.current} of {uploadProgress.total}
                </p>
                <p style={{ color: 'var(--md-sys-color-on-surface)', fontWeight: 500, marginBottom: '16px' }}>
                  {uploadProgress.filename}
                </p>
                {uploadProgress.progressPercent !== undefined && (
                  <div>
                    <div className={styles.progressBarBg}>
                      <div
                        className={styles.progressBarFill}
                        style={{ width: `${uploadProgress.progressPercent}%` }}
                      />
                    </div>
                    <div className={styles.progressStats}>
                      <span>{formatSize(uploadProgress.loadedBytes || 0)} / {formatSize(uploadProgress.totalBytes || 0)}</span>
                      <span>{formatSpeed(uploadProgress.speedBps || 0)}</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>Starting upload...</p>
            )}
          </div>
        </div>
      )}

      {/* Book Detail Modal */}
      {bookDetail && (
        <div className={styles.uploadOverlay} onClick={() => setBookDetail(null)}>
          <div className={styles.bookDetailModal} onClick={e => e.stopPropagation()}>
            <div className={styles.bookDetailHeader}>
              <h2>Book Details</h2>
              <button className={styles.closeBtn} onClick={() => setBookDetail(null)}>
                <X size={24} />
              </button>
            </div>

            <div className={styles.bookDetailContent}>
              <div className={styles.bookDetailCover}>
                {bookDetail.coverUrl ? (
                  <img src={bookDetail.coverUrl} alt="Cover" />
                ) : bookDetail.mimeType === 'application/epub+zip' ? (
                  <EpubCover url={`/api/extract-cover?id=${bookDetail.id}`} onError={() => {
                    // Fallback handled by component
                  }} />
                ) : bookDetail.mimeType === 'application/pdf' ? (
                  <PdfCover url={`/api/extract-cover?id=${bookDetail.id}`} onError={() => {
                    // Fallback handled by component
                  }} />
                ) : (
                  <div className={styles.bookCoverPlaceholder}>
                    {getBookCover(bookDetail)}
                  </div>
                )}
              </div>

              <div className={styles.bookMetaForm}>
                <div>
                  <label className={styles.formLabel}>
                    <Tag size={14} /> Category
                  </label>
                  <select
                    className={styles.inputField}
                    value={bookDetail.category || 'uncategorized'}
                    onChange={(e) => assignCategory(bookDetail.id, e.target.value)}
                  >
                    {CATEGORIES.filter(c => c.id !== 'all').map(cat => (
                      <option key={cat.id} value={cat.id}>
                        {cat.icon} {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className={styles.formLabel}>
                    <BookMarked size={14} /> Title
                  </label>
                  <input
                    className={styles.inputField}
                    value={metaForm.filename}
                    onChange={e => setMetaForm({...metaForm, filename: e.target.value})}
                  />
                </div>

                <div>
                  <label className={styles.formLabel}>
                    <User size={14} /> Author
                  </label>
                  <input
                    className={styles.inputField}
                    placeholder="e.g., Isaac Asimov"
                    value={metaForm.author}
                    onChange={e => setMetaForm({...metaForm, author: e.target.value})}
                  />
                </div>

                <div>
                  <label className={styles.formLabel}>
                    <Calendar size={14} /> Year
                  </label>
                  <input
                    className={styles.inputField}
                    placeholder="e.g., 1951"
                    value={metaForm.year}
                    onChange={e => setMetaForm({...metaForm, year: e.target.value})}
                  />
                </div>

                <div>
                  <label className={styles.formLabel}>Cover Image URL</label>
                  <input
                    className={styles.inputField}
                    placeholder="https://..."
                    value={metaForm.coverUrl}
                    onChange={e => setMetaForm({...metaForm, coverUrl: e.target.value})}
                  />
                </div>

                <div>
                  <label className={styles.formLabel}>Description</label>
                  <textarea
                    className={styles.inputField}
                    rows={4}
                    placeholder="Book synopsis..."
                    value={metaForm.description}
                    onChange={e => setMetaForm({...metaForm, description: e.target.value})}
                  />
                </div>
              </div>

              <div className={styles.bookDetailActions}>
                <button className={styles.btnSecondary} onClick={() => setBookDetail(null)}>Cancel</button>
                <button className={styles.btnPrimary} onClick={() => openReader(bookDetail)}>
                  <BookOpen size={16} /> Read Now
                </button>
                <button className={styles.btnPrimary} onClick={saveMetadata}>
                  <Edit2 size={16} /> Save Changes
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reader Modal */}
      {readerContext && (
        <div className={styles.uploadOverlay} onClick={() => setReaderContext(null)}>
          <div className={styles.readerModal} onClick={e => e.stopPropagation()}>
            <div className={styles.readerHeader}>
              <div className={styles.readerTitle}>
                <BookOpen size={18} />
                <span>{readerContext.filename}</span>
                {readerContext.author && <span className={styles.readerAuthor}> by {readerContext.author}</span>}
              </div>
              <div className={styles.readerActions}>
                <button className={styles.actionBtn} onClick={() => handleDownload(readerContext)} title="Download">
                  <Download size={16} /> Download
                </button>
                <button className={styles.closeBtn} onClick={() => setReaderContext(null)}>
                  <X size={24} />
                </button>
              </div>
            </div>
            <div className={styles.readerBody}>
              {readerContext.mimeType?.startsWith('application/epub') ? (
                <div className={styles.epubContainer}>
                  <EpubViewer url={`/api/stream?id=${readerContext.id}`} />
                </div>
              ) : readerContext.mimeType === 'application/pdf' ? (
                <PdfViewer url={`/api/stream?id=${readerContext.id}`} />
              ) : (
                <div className={styles.noPreview}>
                  <BookMarked size={64} style={{ opacity: 0.5, marginBottom: '16px' }} />
                  <p>No preview available for this format</p>
                  <button className={styles.btnPrimary} onClick={() => handleDownload(readerContext)}>
                    <Download size={16} /> Download to Read
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* ====== MOBILE CATEGORY CHIPS ====== */}
      {/* Rendered inside contentWrapper, before content */}

      {/* ====== MOBILE FAB ====== */}
      <div className={styles.fab}>
        <button
          className={styles.fabMain}
          onClick={() => fileInputRef.current?.click()}
          aria-label="Upload book"
        >
          <Upload size={24} />
        </button>
      </div>

      {/* ====== MOBILE BOTTOM NAV ====== */}
      <nav className={styles.mobileBottomNav}>
        <Link href="/" className={styles.mobileNavItem}>
          <HardDrive size={22} />
          <span>Drive</span>
        </Link>
        <Link href="/books" className={`${styles.mobileNavItem} ${styles.mobileNavActive}`}>
          <BookOpen size={22} />
          <span>Library</span>
        </Link>
        <button
          className={styles.mobileNavItem}
          onClick={() => setMobileMenuOpen(true)}
        >
          <Menu size={22} />
          <span>Menu</span>
        </button>
      </nav>

      </div>
  )
}
