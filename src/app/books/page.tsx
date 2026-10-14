"use client";

import { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import styles from "./page.module.css";
import {
  BookOpen, Upload, Search, LayoutGrid, List, X, ChevronLeft, ChevronRight,
  BookMarked, HardDrive, FolderOpen, Library, Menu, Plus, User,
} from "lucide-react";
import BookCoverImage from "@/components/viewers/BookCoverImage";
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
import { useNotification } from "@/contexts/NotificationContext";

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

// The scroll compensation must land before paint, but this page is also
// prerendered — on the server the layout variant only logs a warning.
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Thin spaces every three digits — done by hand so the server and the browser
 *  can never disagree about which space character ICU would have used. */
function formatCount(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009');
}

/** Compact page list: first, last, the current page and its neighbours. */
function pageWindow(current: number, total: number): (number | 'gap')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, current, current - 1, current + 1]);
  if (current <= 3) [2, 3, 4].forEach(p => pages.add(p));
  if (current >= total - 2) [total - 3, total - 2, total - 1].forEach(p => pages.add(p));
  const sorted = [...pages].filter(p => p >= 1 && p <= total).sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  sorted.forEach((page, index) => {
    if (index > 0 && page - (sorted[index - 1] ?? 0) > 1) out.push('gap');
    out.push(page);
  });
  return out;
}

function cleanAiString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export default function LibraryPage() {
  const router = useRouter();
  const { can: canSection, isAdmin } = useRequireSection('books');
  const { pushNotice } = useNotification();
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
  // Favourites are keyed "disk:id", not by id: ids are message ids, unique per
  // disk only, so a flat set of numbers would star the wrong book as soon as a
  // second disk is in the list.
  const [favoriteKeys, setFavoriteKeys] = useState<Set<string>>(new Set());
  const [disks, setDisks] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedDisk, setSelectedDisk] = useState('');
  // Categories the user added on top of the built-in list, kept server-side so
  // they survive a reload and show up for everyone.
  const [customCategories, setCustomCategories] = useState<BookCategory[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The chip strip scrolls horizontally, so the active category is kept in view
  // instead of hiding somewhere off the right edge.
  const activeChipRef = useRef<HTMLButtonElement | null>(null);
  // Phones only: the top bar and the chip strip hand their space back while the
  // user scrolls down the grid, and come back on the first upward flick.
  const contentRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const lastScrollTopRef = useRef(0);
  const chromeHeightRef = useRef(0);
  // Collapsing chrome that sits *above* the scroller makes the scroller taller,
  // which would yank the grid upward. The offset is paid back to scrollTop in a
  // layout effect, so the books stay exactly where the finger left them.
  const scrollCompensationRef = useRef(0);
  const [chromeHidden, setChromeHidden] = useState(false);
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

  useEffect(() => {
    activeChipRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [selectedCategory]);

  const handleContentScroll = useCallback(() => {
    const el = contentRef.current;
    if (!el) return;
    if (!window.matchMedia('(max-width: 768px)').matches) return;
    const top = el.scrollTop;
    const delta = top - lastScrollTopRef.current;
    // Momentum scrolling fires constantly; only a deliberate move counts.
    if (Math.abs(delta) < 8) return;
    lastScrollTopRef.current = top;

    if (delta > 0 && !chromeHidden) {
      const active = document.activeElement;
      // Never pull the search field out from under someone who is typing in it.
      if (active instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName)) return;
      const height = chromeRef.current?.offsetHeight ?? 0;
      // Below that mark there is not enough scrolled distance to pay the
      // collapse back, and the grid would visibly jump.
      if (height === 0 || top < height + 24) return;
      chromeHeightRef.current = height;
      scrollCompensationRef.current = -height;
      setChromeHidden(true);
    } else if (delta < 0 && chromeHidden) {
      scrollCompensationRef.current = chromeHeightRef.current;
      setChromeHidden(false);
    }
  }, [chromeHidden]);

  useIsomorphicLayoutEffect(() => {
    const offset = scrollCompensationRef.current;
    if (offset === 0) return;
    scrollCompensationRef.current = 0;
    const el = contentRef.current;
    if (!el) return;
    el.scrollTop += offset;
    lastScrollTopRef.current = el.scrollTop;
  }, [chromeHidden]);

  // A new filter, query or page is a new list: back to the top, controls in view.
  useEffect(() => {
    setChromeHidden(false);
    lastScrollTopRef.current = 0;
    contentRef.current?.scrollTo({ top: 0 });
  }, [selectedCategory, debouncedSearch, currentPage, sortBy, sortOrder, selectedDisk]);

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
      if (selectedDisk) params.set('groupId', selectedDisk);
      const res = await fetch(`/api/books/library?${params.toString()}`);
      if (res.status === 401) { router.push('/setup'); return; }
      const data = await res.json();
      if (requestId !== requestIdRef.current) return;
      if (!res.ok) throw new Error(data?.error || 'Не удалось загрузить библиотеку');

      setBooks(Array.isArray(data.items) ? data.items : []);
      setMatchedTotal(Number(data.total) || 0);
      if (data.facets) setFacets(data.facets as BookFacets);
      if (Array.isArray(data.disks)) setDisks(data.disks as Array<{ id: string; name: string }>);
    } catch {}
    finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [router, selectedCategory, debouncedSearch, sortBy, sortOrder, currentPage, selectedDisk]);

  useEffect(() => { void loadBooks(); }, [loadBooks]);

  const { isDragging, handleFileUpload } = useBookUpload({
    onUploadComplete: loadBooks,
    disabled: !canUpload,
    groupId: selectedDisk || undefined,
  });

  // Books live in the same index as the drive, so a favourite is just the item
  // id — the same list the drive and the /favorites tab work with.
  useEffect(() => {
    if (!canFavorite) return;
    let cancelled = false;
    fetch('/api/favorites')
      .then(r => r.json())
      .then((d: { idsByDisk?: Record<string, number[]> }) => {
        if (cancelled) return;
        const keys = new Set<string>();
        for (const [disk, ids] of Object.entries(d.idsByDisk ?? {})) {
          for (const id of ids) keys.add(`${disk}:${id}`);
        }
        setFavoriteKeys(keys);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [canFavorite]);

  const toggleFavorite = useCallback(async (book: BookItem) => {
    const key = `${book.groupId ?? ''}:${book.id}`;
    const wasFavorite = favoriteKeys.has(key);
    setFavoriteKeys(prev => {
      const next = new Set(prev);
      if (wasFavorite) next.delete(key); else next.add(key);
      return next;
    });
    try {
      const res = await fetch('/api/favorites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: wasFavorite ? 'remove' : 'add',
          itemId: book.id,
          ...(book.groupId ? { groupId: book.groupId } : {}),
        }),
      });
      if (!res.ok) throw new Error('favorite request failed');
    } catch {
      setFavoriteKeys(prev => {
        const next = new Set(prev);
        if (wasFavorite) next.add(key); else next.delete(key);
        return next;
      });
    }
  }, [favoriteKeys]);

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
    // The disk travels with every write: without it the server falls back to the
    // default disk, where this id names a different book entirely.
    const metaPayload = { ids: [bookId], ...(book.groupId ? { groupId: book.groupId } : {}), path: book.path, category, filename: book.filename || '', author: book.author || '', year: book.year || '', description: book.description || '', coverUrl: book.coverUrl || '', tags: book.tags || [], isBroken: Boolean(book.isBroken) };
    // Both writes are checked: the card used to change even when both failed,
    // and the index and the Telegram caption could drift apart unnoticed.
    try {
      const [captionRes, indexRes] = await Promise.all([
        fetch('/api/metadata', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metaPayload) }),
        fetch('/api/disk-index', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metaPayload) }),
      ]);
      if (!indexRes.ok) {
        const data = await indexRes.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? 'Не удалось сменить категорию');
      }
      if (!captionRes.ok) pushNotice('Категория сохранена, но подпись файла в Telegram не обновилась', 'info');
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : 'Не удалось сменить категорию', 'error');
      return;
    }
    setBooks(prev => prev.map(b => b.id === bookId ? { ...b, category } : b));
    if (bookDetail?.id === bookId) setBookDetail(prev => prev ? { ...prev, category } : null);
    // The card is already updated; this brings the category counters — and, when
    // a category filter is on, the page itself — back in line with the server.
    void loadBooks();
  };

  const handleDelete = async (book: BookItem) => {
    if (!confirm('Вы уверены, что хотите удалить эту книгу?')) return;
    try {
      const res = await fetch('/api/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [book.id], ...(book.groupId ? { groupId: book.groupId } : {}) }),
      });
      // The card goes only when the server agrees; a refusal used to remove it
      // anyway, until the next reload brought the book back.
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? 'Не удалось удалить книгу');
      }
      setBooks(prev => prev.filter(b => !(b.id === book.id && b.groupId === book.groupId)));
      void loadBooks();
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : 'Не удалось удалить книгу', 'error');
    }
  };

  const saveMetadata = async () => {
    if (!bookDetail || metadataSaving) return;
    const tags = metaForm.tags.split(',').map(tag => tag.trim()).filter(Boolean);
    const payload = { ids: [bookDetail.id], ...(bookDetail.groupId ? { groupId: bookDetail.groupId } : {}), path: bookDetail.path, ...metaForm, tags };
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

      setBooks(prev => prev.map(b => b.id === bookDetail.id && b.groupId === bookDetail.groupId ? updatedBook : b));
      setInitialMetaForm(metaForm);
      setShowUnsavedBookDialog(false);
      setBookDetail(null);
      // Author and title feed the sort and the search, so the page order may
      // have changed under the edit.
      void loadBooks();

      void syncCaption(payload);
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : 'Не удалось сохранить сведения о книге', 'error');
    }
    finally {
      setMetadataSaving(false);
    }
  };

  const toggleBookBroken = async (book: BookItem) => {
    if (metadataSaving) return;
    const nextValue = !book.isBroken;
    const payload = { ids: [book.id], ...(book.groupId ? { groupId: book.groupId } : {}), path: book.path, isBroken: nextValue };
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
      setBooks(prev => prev.map(b => b.id === book.id && b.groupId === book.groupId ? { ...b, isBroken: nextValue } : b));
      setBookDetail(prev => prev?.id === book.id ? { ...prev, isBroken: nextValue } : prev);

      void syncCaption(payload);
    } catch (error) {
      pushNotice(error instanceof Error ? error.message : 'Не удалось обновить отметку', 'error');
    }
    finally {
      setMetadataSaving(false);
    }
  };

  /**
   * The Telegram caption, written after the index. Its failure is reported
   * rather than dropped: until it succeeds a rebuild would bring the old
   * values back.
   */
  const syncCaption = async (payload: Record<string, unknown>) => {
    try {
      const res = await fetch('/api/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error();
    } catch {
      pushNotice('Сведения сохранены, но подпись файла в Telegram не обновилась', 'info');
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

  // `/books?book=123&groupId=…` opens that one book, whatever page of the
  // library it would otherwise sit on — the analytics page links here from its
  // list of files the indexer could not read. Read straight from the location:
  // pulling in useSearchParams for one parameter would put a Suspense boundary
  // around the whole page.
  //
  // The disk matters: the id is a message id, unique per disk only, and the
  // library spans every disk the reader may open — without `groupId` the first
  // book with that id on any of them was opened, often not the one linked.
  // A link without it (older bookmarks) still works as before.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = Number(params.get('book'));
    if (!Number.isInteger(requested) || requested <= 0) return;
    const requestedDisk = params.get('groupId');
    let cancelled = false;
    void (async () => {
      try {
        const query = new URLSearchParams({ ids: String(requested) });
        if (requestedDisk !== null && requestedDisk !== '') query.set('groupId', requestedDisk);
        const res = await fetch(`/api/books/library?${query.toString()}`);
        const data = await res.json().catch(() => ({})) as { items?: BookItem[] };
        // With a disk named the answer is confined to it already; the match
        // is only a guard in case a row comes back without its disk.
        const items = data.items ?? [];
        const book = items.find(item => item.groupId === requestedDisk) ?? items[0];
        if (!cancelled && book !== undefined) openBookDetail(book);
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
        // The id alone is a message id: it only means something together with
        // the disk the book was listed from.
        body: JSON.stringify({ id: bookDetail.id, ...(bookDetail.groupId ? { groupId: bookDetail.groupId } : {}) }),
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
    const diskParam = book.groupId ? `&groupId=${encodeURIComponent(book.groupId)}` : '';
    // One image endpoint for every format now. PDF used to be downloaded whole
    // and rendered by pdfjs in the browser — on a disk of scans that is a
    // book-sized transfer per card, repeated on every scroll back.
    const extension = (book.filename || '').split('.').pop()?.toLowerCase() ?? '';
    if (['epub', 'pdf', 'djvu', 'djv'].includes(extension)) {
      return <BookCoverImage url={`/api/extract-cover?id=${book.id}${diskParam}`} className={styles['bookCover']} onError={() => {}} />;
    }
    return <BookMarked size={48} />;
  };

  const booksInCategory = categoryCount(selectedCategory);

  return (
    <div className={styles['container']}>
      {mobileMenuOpen && <div className={styles['mobileMenuOverlay']} onClick={() => setMobileMenuOpen(false)} />}

      <Sidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)} activePage="books" />

      <div className={`${styles['main']} ${sidebarCollapsed ? styles['mainExpanded'] : ''}`}>
        {!sidebarCollapsed && showCategories && (
          <CategorySidebar categories={allCategories} counts={facets.categories} total={facets.total} selectedCategory={selectedCategory} onSelect={applyCategory} onHide={() => setShowCategories(false)} />
        )}

        <div className={styles['contentWrapper']}>
          {/* Header + category chips. On desktop this wrapper is display:contents,
              so the two keep their own places in the column; on a phone it is the
              block that collapses away while scrolling down. */}
          <div ref={chromeRef} className={`${styles['mobileChrome']} ${chromeHidden ? styles['mobileChromeHidden'] : ''}`}>
          <div className={styles['header']}>
            {/* Row 1 on desktop: where you are and what the library holds.
                Hidden on phones, where the screen is the context. */}
            <div className={styles['headerTitle']}>
              <h1>Библиотека</h1>
              <div className={styles['stats']}>
                <BookMarked size={15} />
                {selectedCategory === 'all'
                  ? `${formatCount(facets.total)} книг`
                  : `${formatCount(booksInCategory)} из ${formatCount(facets.total)}`}
                <span className={styles['statsDot']}>·</span>
                <User size={14} /> {formatCount(facets.authorCount)} авторов
                <span className={styles['statsDot']}>·</span>
                {formatSize(facets.totalSize)}
              </div>
            </div>

            <div className={styles['headerQuick']}>
              <ThemeToggle />
              {canUpload && (
                <>
                  <input type="file" multiple accept=".epub,.pdf,.mobi,.azw,.azw3,.fb2,.djvu,.djv,.cbz,.cbr" ref={fileInputRef} onChange={handleFileUpload} className={styles['uploadInput']} />
                  <button className={styles['uploadBtn']} onClick={() => fileInputRef.current?.click()}>
                    <Upload size={18} /> <span>Добавить книги</span>
                  </button>
                </>
              )}
            </div>

            <div className={styles['searchBar']}>
              <Search size={18} style={{ marginRight: '8px', opacity: 0.5 }} />
              <input
                type="search"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                placeholder="Название, автор, год..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
              {searchQuery !== '' && (
                <button className={styles['searchClearBtn']} onClick={() => setSearchQuery('')} aria-label="Очистить поиск">
                  <X size={16} />
                </button>
              )}
            </div>

            {/* Row 2 on desktop: everything that changes how the grid is shown. */}
            <div className={styles['headerTools']}>
              <button
                className={`${styles['showCategoriesBtn']} ${showCategories ? styles['showCategoriesBtnActive'] : ''}`}
                onClick={() => setShowCategories(!showCategories)}
                aria-pressed={showCategories}
                title={showCategories ? 'Скрыть категории' : 'Показать категории'}
              >
                <FolderOpen size={16} /><span>Категории</span>
              </button>
              <div className={styles['coverSizeToggle']} role="group" aria-label="Размер обложек">
                <button className={`${styles['coverSizeBtn']} ${coverSize === 'small' ? styles['active'] : ''}`} onClick={() => setCoverSize('small')} title="Мелкие обложки">S</button>
                <button className={`${styles['coverSizeBtn']} ${coverSize === 'medium' ? styles['active'] : ''}`} onClick={() => setCoverSize('medium')} title="Средние обложки">M</button>
                <button className={`${styles['coverSizeBtn']} ${coverSize === 'large' ? styles['active'] : ''}`} onClick={() => setCoverSize('large')} title="Крупные обложки">L</button>
              </div>
              <div className={styles['viewToggle']} role="group" aria-label="Вид списка">
                <button className={`${styles['viewBtn']} ${viewMode === 'grid' ? styles['active'] : ''}`} onClick={() => setViewMode('grid')} title="Сетка" aria-label="Сетка"><LayoutGrid size={18} /></button>
                <button className={`${styles['viewBtn']} ${viewMode === 'list' ? styles['active'] : ''}`} onClick={() => setViewMode('list')} title="Список" aria-label="Список"><List size={18} /></button>
              </div>
              {/* Показывается только при нескольких дисках: с одним выбирать нечего. */}
              {disks.length > 1 && (
                <div className={styles['sortControls']}>
                  <select
                    value={selectedDisk}
                    onChange={e => { setSelectedDisk(e.target.value); setCurrentPage(1); }}
                    className={styles['sortSelect']}
                    aria-label="Диск"
                  >
                    <option value="">Все диски</option>
                    {disks.map(disk => (
                      <option key={disk.id} value={disk.id}>{disk.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className={styles['sortControls']}>
                <select value={`${sortBy}-${sortOrder}`} onChange={e => { const [by, order] = e.target.value.split('-') as [typeof sortBy, typeof sortOrder]; setSortBy(by); setSortOrder(order); setCurrentPage(1); }} className={styles['sortSelect']} aria-label="Сортировка">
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
            </div>
          </div>

          {/* Mobile Category Chips */}
          <div className={styles['mobileCategoryChips']}>
            {allCategories.map(cat => {
              const count = categoryCount(cat.id);
              if (count === 0 && cat.id !== 'all') return null;
              return (
                <button
                  key={cat.id}
                  ref={selectedCategory === cat.id ? activeChipRef : null}
                  className={`${styles['mobileCategoryChip']} ${selectedCategory === cat.id ? styles['mobileCategoryChipActive'] : ''}`}
                  aria-pressed={selectedCategory === cat.id}
                  onClick={() => applyCategory(cat.id)}
                >
                  <span>{cat.icon}</span><span>{cat.name}</span>
                  <span className={styles['mobileCategoryChipCount']}>{count}</span>
                </button>
              );
            })}
          </div>
          </div>

          <div className={styles['content']} ref={contentRef} onScroll={handleContentScroll}>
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
                    key={`${book.groupId ?? ''}:${book.id}`}
                    book={book}
                    viewMode={viewMode}
                    coverSizeClass={getCoverSizeClass()}
                    onDetail={openBookDetail}
                    onReader={b => { setReaderContext(b); setBookDetail(null); }}
                    onDownload={handleDownload}
                    onDelete={canUpload ? handleDelete : undefined}
                    onToggleFavorite={canFavorite ? toggleFavorite : undefined}
                    isFavorite={favoriteKeys.has(`${book.groupId ?? ''}:${book.id}`)}
                    cover={getBookCover(book)}
                    {...(disks.length > 1 && book.groupId
                      ? { diskName: disks.find(disk => disk.id === book.groupId)?.name ?? '' }
                      : {})}
                  />
                ))}
              </div>
            )}
            {!loading && matchedTotal > BOOKS_PER_PAGE && (
              <div className={styles['pagination']}>
                <span className={styles['paginationInfo']}>
                  {formatCount(pageStart + 1)}–{formatCount(Math.min(pageEnd, matchedTotal))} из {formatCount(matchedTotal)}
                </span>
                <div className={styles['paginationControls']}>
                  <button
                    className={styles['paginationBtn']}
                    onClick={() => setCurrentPage(page => Math.max(1, page - 1))}
                    disabled={currentPage === 1}
                    aria-label="Предыдущая страница"
                  >
                    <ChevronLeft size={16} /> <span>Назад</span>
                  </button>
                  {/* Jumping to a page beats clicking "Вперёд" forty times. */}
                  <div className={styles['paginationPages']}>
                    {pageWindow(currentPage, totalPages).map((page, index) => page === 'gap' ? (
                      <span key={`gap-${index}`} className={styles['paginationGap']}>…</span>
                    ) : (
                      <button
                        key={page}
                        className={`${styles['paginationPage']} ${page === currentPage ? styles['paginationPageActive'] : ''}`}
                        onClick={() => setCurrentPage(page)}
                        aria-current={page === currentPage ? 'page' : undefined}
                      >
                        {page}
                      </button>
                    ))}
                  </div>
                  <button
                    className={styles['paginationBtn']}
                    onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}
                    disabled={currentPage === totalPages}
                    aria-label="Следующая страница"
                  >
                    <span>Вперёд</span> <ChevronRight size={16} />
                  </button>
                </div>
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
          onDownload={handleDownload}
          onAssignCategory={assignCategory}
          onToggleBroken={toggleBookBroken}
          onAiFill={fillMetadataWithAi}
          canAiFill={canUpload}
          canEdit={canUpload}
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
        <Link href="/books" aria-current="page" className={`${styles['mobileNavItem']} ${styles['mobileNavActive']}`}><BookOpen size={22} /><span>Библиотека</span></Link>
        <Link href="/books/collections" className={styles['mobileNavItem']}><Library size={22} /><span>Подборки</span></Link>
        <button className={styles['mobileNavItem']} onClick={() => setMobileMenuOpen(true)}><Menu size={22} /><span>Меню</span></button>
      </nav>
    </div>
  );
}
