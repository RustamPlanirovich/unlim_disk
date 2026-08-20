"use client";

import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import styles from "./page.module.css";
import {
  BookOpen, Upload, Search, LayoutGrid, List, X,
  BookMarked, HardDrive, FolderOpen, Library, Menu, Plus, User,
} from "lucide-react";
import PdfCover from "@/components/viewers/PdfCover";
import EpubCover from "@/components/viewers/EpubCover";
import ThemeToggle from "@/components/theme/ThemeToggle";
import Sidebar from "@/components/Sidebar";
import { BookItem, type BookCategory, type BookFacets, CATEGORIES } from "@/lib/books/types";
import { getItemStreamUrl } from "@/lib/drive/types";
import { formatSize } from "@/lib/files/formatters";
import { useRequireSection } from "@/hooks/useSectionAccess";
import { useBookUpload } from "@/hooks/useBookUpload";
import CategorySidebar from "@/components/books/CategorySidebar";
import BookCard from "@/components/books/BookCard";
import BookDetailModal from "@/components/books/BookDetailModal";
import BookReaderModal from "@/components/books/BookReaderModal";

const BOOKS_PER_PAGE = 50;
// Typing is not a reason to hit the server on every keystroke.
const SEARCH_DEBOUNCE_MS = 300;
const EMPTY_FACETS: BookFacets = { total: 0, totalSize: 0, authorCount: 0, categories: {} };
type AiFillState = 'success' | 'error' | null;

interface AiMetadataResponse {
  filename?: unknown;
  author?: unknown;
  year?: unknown;
  description?: unknown;
  tags?: unknown;
  error?: unknown;
  details?: unknown;
}

function cleanAiString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export default function LibraryPage() {
  const router = useRouter();
  const { can: canSection, isAdmin } = useRequireSection('books');
  // Uploading goes through the admin-only /api/upload, so a plain user gets no
  // upload affordances at all — `null` (auth not answered yet) counts as "no",
  // otherwise the buttons flash for everyone on every load.
  const canUpload = isAdmin === true;
  const canFavorite = canSection('favorites');
  // Only the books on the current page: the server does the filtering, sorting
  // and slicing, and `facets` carries the library-wide counters that used to be
  // derived from holding every book in the browser.
  const [books, setBooks] = useState<BookItem[]>([]);
  const [facets, setFacets] = useState<BookFacets>(EMPTY_FACETS);
  const [matchedTotal, setMatchedTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  // A page or filter change is a round trip now, so it gets its own quieter
  // indicator rather than blanking the grid.
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<'title' | 'author' | 'year' | 'date' | 'size'>('title');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [showCategories, setShowCategories] = useState(true);
  const [coverSize, setCoverSize] = useState<'small' | 'medium' | 'large'>('medium');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [bookDetail, setBookDetail] = useState<BookItem | null>(null);
  const [readerContext, setReaderContext] = useState<BookItem | null>(null);
  const [metaForm, setMetaForm] = useState({ description: '', author: '', year: '', coverUrl: '', filename: '', tags: '' });
  const [initialMetaForm, setInitialMetaForm] = useState({ description: '', author: '', year: '', coverUrl: '', filename: '', tags: '' });
  const [showUnsavedBookDialog, setShowUnsavedBookDialog] = useState(false);
  const [metadataSaving, setMetadataSaving] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiFillState, setAiFillState] = useState<AiFillState>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [favoriteIds, setFavoriteIds] = useState<Set<number>>(new Set());
  // Categories the user added on top of the built-in list, kept server-side so
  // they survive a reload and show up for everyone.
  const [customCategories, setCustomCategories] = useState<BookCategory[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Responses can land out of order once filters change quickly; only the newest
  // request is allowed to write to state.
  const requestIdRef = useRef(0);

  // A new search term always starts from the first page, so both are committed
  // in one render — otherwise the page reset would fire a second request.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
      setCurrentPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // One request per view: fifty rows plus the counters, whatever the library's
  // size. The whole index used to be pulled into the browser on every load.
  const loadBooks = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setRefreshing(true);
    try {
      const params = new URLSearchParams({
        category: selectedCategory,
        q: debouncedSearch,
        sortBy,
        sortOrder,
        limit: String(BOOKS_PER_PAGE),
        offset: String((currentPage - 1) * BOOKS_PER_PAGE),
      });
      const res = await fetch(`/api/books/library?${params.toString()}`);
      if (res.status === 401) { router.push('/setup'); return; }
      const data = await res.json();
      if (requestId !== requestIdRef.current) return;
      if (!res.ok) throw new Error(data?.error || 'Не удалось загрузить библиотеку');

      setBooks(Array.isArray(data.items) ? data.items : []);
      setMatchedTotal(Number(data.total) || 0);
      if (data.facets) setFacets(data.facets as BookFacets);
    } catch {}
    finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [router, selectedCategory, debouncedSearch, sortBy, sortOrder, currentPage]);

  useEffect(() => { void loadBooks(); }, [loadBooks]);

  const { isDragging, handleFileUpload } = useBookUpload({
    onUploadComplete: loadBooks,
    disabled: !canUpload,
  });

  // Books live in the same index as the drive, so a favourite is just the item
  // id — the same list the drive and the /favorites tab work with.
  useEffect(() => {
    if (!canFavorite) return;
    let cancelled = false;
    fetch('/api/favorites')
      .then(r => r.json())
      .then(d => { if (!cancelled) setFavoriteIds(new Set((d.ids || []) as number[])); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [canFavorite]);

  const toggleFavorite = useCallback(async (book: BookItem) => {
    const wasFavorite = favoriteIds.has(book.id);
    setFavoriteIds(prev => {
      const next = new Set(prev);
      if (wasFavorite) next.delete(book.id); else next.add(book.id);
      return next;
    });
    try {
      const res = await fetch('/api/favorites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: wasFavorite ? 'remove' : 'add', itemId: book.id }),
      });
      if (!res.ok) throw new Error('favorite request failed');
    } catch {
      setFavoriteIds(prev => {
        const next = new Set(prev);
        if (wasFavorite) next.add(book.id); else next.delete(book.id);
        return next;
      });
    }
  }, [favoriteIds]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/books/categories')
      .then(r => r.json())
      .then(d => { if (!cancelled && Array.isArray(d.categories)) setCustomCategories(d.categories as BookCategory[]); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Built-ins first, then the user's own, then anything a book is still tagged
  // with that neither list knows about — so an unknown id keeps a readable row
  // instead of vanishing from the sidebar and the form.
  const allCategories = useMemo<BookCategory[]>(() => {
    const known = new Set([...CATEGORIES, ...customCategories].map(category => category.id));
    const orphans = Object.keys(facets.categories)
      .filter(id => id && !known.has(id))
      .map<BookCategory>(id => ({ id, name: id, icon: '🏷️', color: '#64748b' }));
    return [...CATEGORIES, ...customCategories, ...orphans];
  }, [customCategories, facets.categories]);

  /** The book form assigns a real category, so the "all" pseudo-row is dropped. */
  const selectableCategories = useMemo(() => allCategories.filter(cat => cat.id !== 'all'), [allCategories]);

  const createCategory = useCallback(async (name: string): Promise<BookCategory | null> => {
    try {
      const res = await fetch('/api/books/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok || !data?.category) return null;
      if (Array.isArray(data.categories)) setCustomCategories(data.categories as BookCategory[]);
      return data.category as BookCategory;
    } catch {
      return null;
    }
  }, []);

  // Category and sort changes reset paging in the same render as the change
  // itself, so each one costs exactly one request.
  const applyCategory = useCallback((category: string) => {
    setSelectedCategory(category);
    setCurrentPage(1);
  }, []);

  const categoryCount = useCallback((categoryId: string): number => (
    categoryId === 'all' ? facets.total : facets.categories[categoryId] ?? 0
  ), [facets]);

  const totalPages = Math.max(1, Math.ceil(matchedTotal / BOOKS_PER_PAGE));
  const pageStart = (currentPage - 1) * BOOKS_PER_PAGE;
  const pageEnd = pageStart + BOOKS_PER_PAGE;
  const hasBookDetailChanges = useMemo(() => (
    metaForm.filename !== initialMetaForm.filename ||
    metaForm.description !== initialMetaForm.description ||
    metaForm.author !== initialMetaForm.author ||
    metaForm.year !== initialMetaForm.year ||
    metaForm.coverUrl !== initialMetaForm.coverUrl ||
    metaForm.tags !== initialMetaForm.tags
  ), [metaForm, initialMetaForm]);

  const closeBookDetail = useCallback(() => {
    setShowUnsavedBookDialog(false);
    setBookDetail(null);
  }, []);

  const requestCloseBookDetail = useCallback(() => {
    if (hasBookDetailChanges) {
      setShowUnsavedBookDialog(true);
      return;
    }
    closeBookDetail();
  }, [closeBookDetail, hasBookDetailChanges]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (readerContext) setReaderContext(null);
        else if (bookDetail) requestCloseBookDetail();
        else if (mobileMenuOpen) setMobileMenuOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [readerContext, bookDetail, mobileMenuOpen, requestCloseBookDetail]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const assignCategory = async (bookId: number, category: string) => {
    const book = books.find(b => b.id === bookId);
    if (!book) return;
    const metaPayload = { ids: [bookId], path: book.path, category, filename: book.filename || '', author: book.author || '', year: book.year || '', description: book.description || '', coverUrl: book.coverUrl || '', tags: book.tags || [], isBroken: Boolean(book.isBroken) };
    try {
      await Promise.all([
        fetch('/api/metadata', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metaPayload) }),
        fetch('/api/disk-index', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metaPayload) }),
      ]);
    } catch {}
    setBooks(prev => prev.map(b => b.id === bookId ? { ...b, category } : b));
    if (bookDetail?.id === bookId) setBookDetail(prev => prev ? { ...prev, category } : null);
    // The card is already updated; this brings the category counters — and, when
    // a category filter is on, the page itself — back in line with the server.
    void loadBooks();
  };

  const handleDelete = async (book: BookItem) => {
    if (!confirm('Вы уверены, что хотите удалить эту книгу?')) return;
    try {
      await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [book.id] }) });
      setBooks(prev => prev.filter(b => b.id !== book.id));
      void loadBooks();
    } catch {}
  };

  const saveMetadata = async () => {
    if (!bookDetail || metadataSaving) return;
    const tags = metaForm.tags.split(',').map(tag => tag.trim()).filter(Boolean);
    const payload = { ids: [bookDetail.id], path: bookDetail.path, ...metaForm, tags };
    const updatedBook = { ...bookDetail, ...metaForm, tags };
    setMetadataSaving(true);
    try {
      const res = await fetch('/api/disk-index', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Не удалось сохранить сведения о книге');
      }

      setBooks(prev => prev.map(b => b.id === bookDetail.id ? updatedBook : b));
      setInitialMetaForm(metaForm);
      setShowUnsavedBookDialog(false);
      setBookDetail(null);
      // Author and title feed the sort and the search, so the page order may
      // have changed under the edit.
      void loadBooks();

      fetch('/api/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    } catch {}
    finally {
      setMetadataSaving(false);
    }
  };

  const toggleBookBroken = async (book: BookItem) => {
    if (metadataSaving) return;
    const nextValue = !book.isBroken;
    const payload = { ids: [book.id], path: book.path, isBroken: nextValue };
    setMetadataSaving(true);
    try {
      const res = await fetch('/api/disk-index', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Не удалось обновить отметку');
      }
      setBooks(prev => prev.map(b => b.id === book.id ? { ...b, isBroken: nextValue } : b));
      setBookDetail(prev => prev?.id === book.id ? { ...prev, isBroken: nextValue } : prev);

      fetch('/api/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    } catch {}
    finally {
      setMetadataSaving(false);
    }
  };

  const openBookDetail = useCallback((book: BookItem) => {
    const nextMetaForm = { filename: book.filename || '', description: book.description || '', author: book.author || '', year: book.year || '', coverUrl: book.coverUrl || '', tags: (book.tags || []).join(', ') };
    setBookDetail(book);
    setAiError('');
    setAiFillState(null);
    setShowUnsavedBookDialog(false);
    setMetaForm(nextMetaForm);
    setInitialMetaForm(nextMetaForm);
  }, []);

  // `/books?book=123` opens that one book, whatever page of the library it
  // would otherwise sit on — the analytics page links here from its list of
  // files the indexer could not read. Read straight from the location: pulling
  // in useSearchParams for one parameter would put a Suspense boundary around
  // the whole page.
  useEffect(() => {
    const requested = Number(new URLSearchParams(window.location.search).get('book'));
    if (!Number.isInteger(requested) || requested <= 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/books/library?ids=${requested}`);
        const data = await res.json().catch(() => ({})) as { items?: BookItem[] };
        const book = data.items?.[0];
        if (!cancelled && book) openBookDetail(book);
      } catch {}
      // Dropping the parameter keeps a reload from reopening a modal the user
      // has already closed.
      window.history.replaceState(null, '', window.location.pathname);
    })();
    return () => { cancelled = true; };
  }, [openBookDetail]);

  const handleDownload = (book: BookItem) => {
    const filename = book.filename || 'download';
    const link = document.createElement('a');
    link.href = getItemStreamUrl(book, true);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const fillMetadataWithAi = async () => {
    if (!bookDetail || aiLoading) return;
    setAiLoading(true);
    setAiError('');
    setAiFillState(null);
    try {
      const res = await fetch('/api/books/ai-metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: bookDetail.id }),
      });
      const data = await res.json().catch(() => ({})) as AiMetadataResponse;
      if (!res.ok) {
        const details = cleanAiString(data.details);
        const rawMessage = cleanAiString(data.error);
        const message = rawMessage.length > 0 ? rawMessage : 'AI helper failed';
        throw new Error(`${message}${details.length > 0 ? `: ${details}` : ''}`);
      }
      const aiValues = {
        filename: cleanAiString(data.filename),
        author: cleanAiString(data.author),
        year: cleanAiString(data.year),
        description: cleanAiString(data.description),
        tags: Array.isArray(data.tags)
          ? data.tags.map(cleanAiString).filter((tag): tag is string => tag.length > 0)
          : [],
      };
      const hasAiData = Boolean(
        aiValues.filename ||
        aiValues.author ||
        aiValues.year ||
        aiValues.description ||
        aiValues.tags.length
      );

      if (!hasAiData) {
        throw new Error('AI не вернул данные для заполнения');
      }

      setMetaForm(prev => ({
        filename: aiValues.filename || prev.filename,
        author: aiValues.author || prev.author,
        year: aiValues.year || prev.year,
        coverUrl: prev.coverUrl,
        description: aiValues.description || prev.description,
        tags: aiValues.tags.length ? aiValues.tags.join(', ') : prev.tags,
      }));
      setAiFillState('success');
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'AI helper failed');
      setAiFillState('error');
    } finally {
      setAiLoading(false);
    }
  };

  const getCoverSizeClass = (): string => {
    if (coverSize === 'small') return styles['bookCoverContainerSmall'] ?? '';
    if (coverSize === 'large') return styles['bookCoverContainerLarge'] ?? '';
    return styles['bookCoverContainerMedium'] ?? '';
  };

  const getBookCover = (book: BookItem): React.ReactNode => {
    if (book.coverUrl) return <img src={book.coverUrl} className={styles['bookCover']} alt="Cover" />;
    if (book.mimeType === 'application/epub+zip') return <EpubCover url={`/api/extract-cover?id=${book.id}`} className={styles['bookCover']} onError={() => {}} />;
    if (book.mimeType === 'application/pdf') return <PdfCover url={`/api/extract-cover?id=${book.id}`} className={styles['bookCover']} onError={() => {}} />;
    return <BookMarked size={48} />;
  };

  const booksInCategory = categoryCount(selectedCategory);

  return (
    <div className={styles['container']}>
      {mobileMenuOpen && <div className={styles['mobileMenuOverlay']} onClick={() => setMobileMenuOpen(false)} />}

      <Sidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)} activePage="books" />

      {/* Category Modal for Mobile */}
      {showCategories && (
        <div className={styles['categoryModalOverlay']} onClick={() => setShowCategories(false)}>
          <div className={styles['categoryModal']} onClick={e => e.stopPropagation()}>
            <div className={styles['categoryModalHeader']}>
              <FolderOpen size={18} /><h3>Categories</h3>
              <button className={styles['closeBtn']} onClick={() => setShowCategories(false)}><X size={24} /></button>
            </div>
            <div className={styles['categoryModalList']}>
              {allCategories.map(cat => {
                const count = categoryCount(cat.id);
                if (count === 0 && cat.id !== 'all') return null;
                return (
                  <button key={cat.id} className={`${styles['categoryItem']} ${selectedCategory === cat.id ? styles['categoryActive'] : ''}`} onClick={() => { applyCategory(cat.id); setShowCategories(false); }}>
                    <span className={styles['categoryIcon']}>{cat.icon}</span>
                    <span className={styles['categoryName']}>{cat.name}</span>
                    <span className={styles['categoryCount']} style={{ backgroundColor: cat.color }}>{count}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className={`${styles['main']} ${sidebarCollapsed ? styles['mainExpanded'] : ''}`}>
        {!sidebarCollapsed && showCategories && (
          <CategorySidebar categories={allCategories} counts={facets.categories} total={facets.total} selectedCategory={selectedCategory} onSelect={applyCategory} onHide={() => setShowCategories(false)} />
        )}

        <div className={styles['contentWrapper']}>
          <div className={styles['header']}>
            <button className={styles['hamburgerBtn']} onClick={() => setMobileMenuOpen(!mobileMenuOpen)}><Menu size={24} /></button>
            <div className={styles['searchBar']}>
              <Search size={18} style={{ marginRight: '8px', opacity: 0.5 }} />
              <input type="text" placeholder="Поиск книг по названию, автору, году..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
            </div>
            <div className={styles['headerActions']}>
              <div className={styles['stats']}>
                <BookMarked size={16} /> {booksInCategory} of {facets.total} books · <User size={14} /> {facets.authorCount} authors · {formatSize(facets.totalSize)}
              </div>
              <div className={styles['viewToggle']}>
                <button className={`${styles['viewBtn']} ${viewMode === 'grid' ? styles['active'] : ''}`} onClick={() => setViewMode('grid')}><LayoutGrid size={18} /></button>
                <button className={`${styles['viewBtn']} ${viewMode === 'list' ? styles['active'] : ''}`} onClick={() => setViewMode('list')}><List size={18} /></button>
              </div>
              <div className={styles['coverSizeToggle']}>
                <button className={`${styles['coverSizeBtn']} ${coverSize === 'small' ? styles['active'] : ''}`} onClick={() => setCoverSize('small')}>S</button>
                <button className={`${styles['coverSizeBtn']} ${coverSize === 'medium' ? styles['active'] : ''}`} onClick={() => setCoverSize('medium')}>M</button>
                <button className={`${styles['coverSizeBtn']} ${coverSize === 'large' ? styles['active'] : ''}`} onClick={() => setCoverSize('large')}>L</button>
              </div>
              <ThemeToggle />
              {!sidebarCollapsed && (
                <button className={styles['showCategoriesBtn']} onClick={() => setShowCategories(!showCategories)}>
                  <FolderOpen size={16} /><span>Categories</span>
                </button>
              )}
              <div className={styles['sortControls']}>
                <select value={`${sortBy}-${sortOrder}`} onChange={e => { const [by, order] = e.target.value.split('-') as [typeof sortBy, typeof sortOrder]; setSortBy(by); setSortOrder(order); setCurrentPage(1); }} className={styles['sortSelect']}>
                  <option value="title-asc">Название А-Я</option>
                  <option value="title-desc">Название Я-А</option>
                  <option value="author-asc">Автор А-Я</option>
                  <option value="author-desc">Автор Я-А</option>
                  <option value="year-desc">Сначала новые</option>
                  <option value="year-asc">Сначала старые</option>
                  <option value="date-desc">Недавно добавленные</option>
                  <option value="date-asc">Давно добавленные</option>
                  <option value="size-desc">Сначала большие</option>
                  <option value="size-asc">Сначала маленькие</option>
                </select>
              </div>
              {canUpload && (
                <>
                  <input type="file" multiple accept=".epub,.pdf,.mobi,.azw,.azw3,.fb2,.djvu,.djv,.cbz,.cbr" ref={fileInputRef} onChange={handleFileUpload} className={styles['uploadInput']} />
                  <button className={styles['uploadBtn']} onClick={() => fileInputRef.current?.click()}>
                    <Upload size={18} /> Добавить книги
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Mobile Category Chips */}
          <div className={styles['mobileCategoryChips']}>
            {allCategories.map(cat => {
              const count = categoryCount(cat.id);
              if (count === 0 && cat.id !== 'all') return null;
              return (
                <button key={cat.id} className={`${styles['mobileCategoryChip']} ${selectedCategory === cat.id ? styles['mobileCategoryChipActive'] : ''}`} onClick={() => applyCategory(cat.id)}>
                  <span>{cat.icon}</span><span>{cat.name}</span>
                  <span className={styles['mobileCategoryChipCount']}>{count}</span>
                </button>
              );
            })}
          </div>

          <div className={styles['content']}>
            {!loading && refreshing && (
              <div className={styles['loadingState']}>Обновление...</div>
            )}
            {loading ? (
              <div className={styles['loadingState']}>Загрузка библиотеки...</div>
            ) : books.length === 0 ? (
              <div className={styles['emptyState']}>
                <BookOpen size={64} style={{ opacity: 0.3, marginBottom: '16px' }} />
                <h3>{searchQuery ? 'Книги не найдены' : 'Библиотека пуста'}</h3>
                <p>{searchQuery ? 'Попробуйте изменить запрос' : canUpload ? 'Загрузите книги для начала' : 'Здесь пока нет доступных вам книг'}</p>
                {!searchQuery && canUpload && <button className={styles['emptyUploadBtn']} onClick={() => fileInputRef.current?.click()}><Plus size={20} /> Загрузить книги</button>}
              </div>
            ) : (
              <div className={viewMode === 'grid' ? styles['bookGrid'] : styles['bookList']} data-size={coverSize}>
                {books.map(book => (
                  <BookCard
                    key={book.id}
                    book={book}
                    viewMode={viewMode}
                    coverSizeClass={getCoverSizeClass()}
                    onDetail={openBookDetail}
                    onReader={b => { setReaderContext(b); setBookDetail(null); }}
                    onDownload={handleDownload}
                    onDelete={handleDelete}
                    onToggleFavorite={canFavorite ? toggleFavorite : undefined}
                    isFavorite={favoriteIds.has(book.id)}
                    cover={getBookCover(book)}
                  />
                ))}
              </div>
            )}
            {!loading && matchedTotal > BOOKS_PER_PAGE && (
              <div className={styles['pagination']}>
                <button
                  className={styles['paginationBtn']}
                  onClick={() => setCurrentPage(page => Math.max(1, page - 1))}
                  disabled={currentPage === 1}
                >
                  Назад
                </button>
                <span className={styles['paginationInfo']}>
                  {pageStart + 1}-{Math.min(pageEnd, matchedTotal)} из {matchedTotal} · страница {currentPage} / {totalPages}
                </span>
                <button
                  className={styles['paginationBtn']}
                  onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}
                  disabled={currentPage === totalPages}
                >
                  Вперёд
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {isDragging && (
        <div className={styles['dropZoneOverlay']} onClick={() => {}}>
          <div className={styles['dropZoneContent']}>
            <Upload size={64} /><h2>Перетащите книги для загрузки</h2><p>Книги будут добавлены в библиотеку</p>
          </div>
        </div>
      )}

      {bookDetail && (
        <BookDetailModal
          book={bookDetail}
          categories={selectableCategories}
          onCreateCategory={createCategory}
          metaForm={metaForm}
          onMetaChange={setMetaForm}
          onSave={saveMetadata}
          saving={metadataSaving}
          hasChanges={hasBookDetailChanges}
          confirmCloseOpen={showUnsavedBookDialog}
          onClose={requestCloseBookDetail}
          onDismissCloseConfirm={() => setShowUnsavedBookDialog(false)}
          onDiscardChanges={closeBookDetail}
          onOpenReader={b => { setReaderContext(b); setBookDetail(null); }}
          onAssignCategory={assignCategory}
          onToggleBroken={toggleBookBroken}
          onAiFill={fillMetadataWithAi}
          canAiFill={canUpload}
          aiLoading={aiLoading}
          aiError={aiError}
          aiFillState={aiFillState}
          cover={getBookCover(bookDetail)}
        />
      )}

      {readerContext && <BookReaderModal book={readerContext} onClose={() => setReaderContext(null)} />}

      {canUpload && (
        <div className={styles['fab']}>
          <button className={styles['fabMain']} onClick={() => fileInputRef.current?.click()} aria-label="Загрузить книгу"><Upload size={24} /></button>
        </div>
      )}

      <nav className={styles['mobileBottomNav']}>
        {canSection('drive') && <Link href="/" className={styles['mobileNavItem']}><HardDrive size={22} /><span>Диск</span></Link>}
        <Link href="/books" className={`${styles['mobileNavItem']} ${styles['mobileNavActive']}`}><BookOpen size={22} /><span>Библиотека</span></Link>
        <Link href="/books/collections" className={styles['mobileNavItem']}><Library size={22} /><span>Подборки</span></Link>
        <button className={styles['mobileNavItem']} onClick={() => setMobileMenuOpen(true)}><Menu size={22} /><span>Меню</span></button>
      </nav>
    </div>
  );
}
