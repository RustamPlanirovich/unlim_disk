"use client";

import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import styles from "./page.module.css";
import {
  BookOpen, Upload, Search, LayoutGrid, List, Download, Trash2, X,
  BookMarked, HardDrive, FolderOpen, Menu, Plus, User,
} from "lucide-react";
import PdfCover from "@/components/viewers/PdfCover";
import EpubCover from "@/components/viewers/EpubCover";
import ThemeToggle from "@/components/theme/ThemeToggle";
import Sidebar from "@/components/Sidebar";
import { BookItem, BOOK_MIME_TYPES, BOOK_EXTENSIONS, CATEGORIES } from "@/lib/books/types";
import { getItemStreamUrl } from "@/lib/drive/types";
import { formatSize } from "@/lib/files/formatters";
import { isDjvuFile, isFb2File } from "@/lib/files/fileTypes";
import { useBookFiltering } from "@/hooks/useBookFiltering";
import { useBookUpload } from "@/hooks/useBookUpload";
import CategorySidebar from "@/components/books/CategorySidebar";
import BookCard from "@/components/books/BookCard";
import BookDetailModal from "@/components/books/BookDetailModal";

const EpubViewer = dynamic(() => import("@/components/viewers/EpubViewer"), { ssr: false });
const PdfViewer = dynamic(() => import("@/components/viewers/PdfViewer"), { ssr: false });
const DjvuViewer = dynamic(() => import("@/components/viewers/DjvuViewer"), { ssr: false });
const Fb2Viewer = dynamic(() => import("@/components/viewers/Fb2Viewer"), { ssr: false });
const BOOKS_PER_PAGE = 50;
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
  const [books, setBooks] = useState<BookItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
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
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isBook = useCallback((item: { mimeType?: string; filename?: string }): boolean => {
    if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return true;
    const ext = (item.filename || '').split('.').pop()?.toLowerCase();
    return ext ? BOOK_EXTENSIONS.includes(ext) : false;
  }, []);

  const fetchBooks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/disk-index');
      if (res.status === 401) { router.push('/setup'); return; }
      const index = await res.json();
      const allItems: BookItem[] = Object.values(index.items as Record<string, BookItem[]>).flat();
      setBooks(allItems.filter(item => item.type === 'file' && isBook(item)));
    } catch {}
    setLoading(false);
  }, [router, isBook]);

  useEffect(() => { fetchBooks(); }, [fetchBooks]);

  const { isDragging, handleFileUpload } = useBookUpload({
    onUploadComplete: fetchBooks,
  });

  const filteredBooks = useBookFiltering({ books, searchQuery, selectedCategory, sortBy, sortOrder });
  const totalPages = Math.max(1, Math.ceil(filteredBooks.length / BOOKS_PER_PAGE));
  const pageStart = (currentPage - 1) * BOOKS_PER_PAGE;
  const pageEnd = pageStart + BOOKS_PER_PAGE;
  const paginatedBooks = filteredBooks.slice(pageStart, pageEnd);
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
    setCurrentPage(1);
  }, [searchQuery, selectedCategory, sortBy, sortOrder]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const assignCategory = async (bookId: number, category: string) => {
    const book = books.find(b => b.id === bookId);
    if (!book) return;
    const categoryName = CATEGORIES.find(c => c.id === category)?.name;
    const targetPath = category !== 'uncategorized' && categoryName ? `/${categoryName}` : '/';
    if (category !== 'uncategorized' && categoryName) {
      try {
        const checkRes = await fetch('/api/disk-index');
        const indexData = await checkRes.json();
        interface IndexEntry { type: string; name?: string; path?: string; }
        const allItems = (Object.values(indexData.items as Record<string, IndexEntry[]>).flat() as IndexEntry[]);
        const folderExists = allItems.some(item => item.type === 'folder' && item.name === categoryName && item.path === '/');
        if (!folderExists) {
          await fetch('/api/create-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: categoryName, path: '/' }) });
          await new Promise(res => setTimeout(res, 1500));
        }
      } catch {}
    }
    if (targetPath !== book.path) {
      try {
        await fetch('/api/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [bookId], filename: book.filename, newPath: targetPath }) });
        await new Promise(res => setTimeout(res, 500));
      } catch {}
    }
    const metaPayload = { ids: [bookId], path: targetPath, category, filename: book.filename || '', author: book.author || '', year: book.year || '', description: book.description || '', coverUrl: book.coverUrl || '', tags: book.tags || [], isBroken: Boolean(book.isBroken) };
    try {
      await Promise.all([
        fetch('/api/metadata', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metaPayload) }),
        fetch('/api/disk-index', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(metaPayload) }),
      ]);
    } catch {}
    setBooks(prev => prev.map(b => b.id === bookId ? { ...b, category, path: targetPath } : b));
    if (bookDetail?.id === bookId) setBookDetail(prev => prev ? { ...prev, category, path: targetPath } : null);
  };

  const handleDelete = async (book: BookItem) => {
    if (!confirm('Вы уверены, что хотите удалить эту книгу?')) return;
    try {
      await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [book.id] }) });
      setBooks(prev => prev.filter(b => b.id !== book.id));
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

  const openBookDetail = (book: BookItem) => {
    const nextMetaForm = { filename: book.filename || '', description: book.description || '', author: book.author || '', year: book.year || '', coverUrl: book.coverUrl || '', tags: (book.tags || []).join(', ') };
    setBookDetail(book);
    setAiError('');
    setAiFillState(null);
    setShowUnsavedBookDialog(false);
    setMetaForm(nextMetaForm);
    setInitialMetaForm(nextMetaForm);
  };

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

  const totalAuthors = new Set(books.filter(b => b.author).map(b => b.author)).size;
  const totalSize = books.reduce((sum, b) => sum + (b.size || 0), 0);
  const booksInCategory = selectedCategory === 'all' ? books.length
    : selectedCategory === 'uncategorized' ? books.filter(b => !b.category || b.category === 'uncategorized').length
    : books.filter(b => b.category === selectedCategory).length;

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
              {CATEGORIES.map(cat => {
                const count = cat.id === 'all' ? books.length : cat.id === 'uncategorized' ? books.filter(b => !b.category || b.category === 'uncategorized').length : books.filter(b => b.category === cat.id).length;
                if (count === 0 && cat.id !== 'all') return null;
                return (
                  <button key={cat.id} className={`${styles['categoryItem']} ${selectedCategory === cat.id ? styles['categoryActive'] : ''}`} onClick={() => { setSelectedCategory(cat.id); setShowCategories(false); }}>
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
          <CategorySidebar categories={CATEGORIES} books={books} selectedCategory={selectedCategory} onSelect={setSelectedCategory} onHide={() => setShowCategories(false)} />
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
                <BookMarked size={16} /> {booksInCategory} of {books.length} books · <User size={14} /> {totalAuthors} authors · {formatSize(totalSize)}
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
                <select value={`${sortBy}-${sortOrder}`} onChange={e => { const [by, order] = e.target.value.split('-') as [typeof sortBy, typeof sortOrder]; setSortBy(by); setSortOrder(order); }} className={styles['sortSelect']}>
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
              <input type="file" multiple accept=".epub,.pdf,.mobi,.azw,.azw3,.fb2,.djvu,.djv,.cbz,.cbr" ref={fileInputRef} onChange={handleFileUpload} className={styles['uploadInput']} />
              <button className={styles['uploadBtn']} onClick={() => fileInputRef.current?.click()}>
                <Upload size={18} /> Добавить книги
              </button>
            </div>
          </div>

          {/* Mobile Category Chips */}
          <div className={styles['mobileCategoryChips']}>
            {CATEGORIES.map(cat => {
              const count = cat.id === 'all' ? books.length : cat.id === 'uncategorized' ? books.filter(b => !b.category || b.category === 'uncategorized').length : books.filter(b => b.category === cat.id).length;
              if (count === 0 && cat.id !== 'all') return null;
              return (
                <button key={cat.id} className={`${styles['mobileCategoryChip']} ${selectedCategory === cat.id ? styles['mobileCategoryChipActive'] : ''}`} onClick={() => setSelectedCategory(cat.id)}>
                  <span>{cat.icon}</span><span>{cat.name}</span>
                  <span className={styles['mobileCategoryChipCount']}>{count}</span>
                </button>
              );
            })}
          </div>

          <div className={styles['content']}>
            {loading ? (
              <div className={styles['loadingState']}>Загрузка библиотеки...</div>
            ) : filteredBooks.length === 0 ? (
              <div className={styles['emptyState']}>
                <BookOpen size={64} style={{ opacity: 0.3, marginBottom: '16px' }} />
                <h3>{searchQuery ? 'Книги не найдены' : 'Библиотека пуста'}</h3>
                <p>{searchQuery ? 'Попробуйте изменить запрос' : 'Загрузите книги для начала'}</p>
                {!searchQuery && <button className={styles['emptyUploadBtn']} onClick={() => fileInputRef.current?.click()}><Plus size={20} /> Загрузить книги</button>}
              </div>
            ) : (
              <div className={viewMode === 'grid' ? styles['bookGrid'] : styles['bookList']} data-size={coverSize}>
                {paginatedBooks.map(book => (
                  <BookCard
                    key={book.id}
                    book={book}
                    viewMode={viewMode}
                    coverSizeClass={getCoverSizeClass()}
                    onDetail={openBookDetail}
                    onReader={b => { setReaderContext(b); setBookDetail(null); }}
                    onDownload={handleDownload}
                    onDelete={handleDelete}
                    cover={getBookCover(book)}
                  />
                ))}
              </div>
            )}
            {!loading && filteredBooks.length > BOOKS_PER_PAGE && (
              <div className={styles['pagination']}>
                <button
                  className={styles['paginationBtn']}
                  onClick={() => setCurrentPage(page => Math.max(1, page - 1))}
                  disabled={currentPage === 1}
                >
                  Назад
                </button>
                <span className={styles['paginationInfo']}>
                  {pageStart + 1}-{Math.min(pageEnd, filteredBooks.length)} из {filteredBooks.length} · страница {currentPage} / {totalPages}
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
          aiLoading={aiLoading}
          aiError={aiError}
          aiFillState={aiFillState}
          cover={getBookCover(bookDetail)}
        />
      )}

      {readerContext && (
        <div className={styles['uploadOverlay']} onClick={() => setReaderContext(null)}>
          <div className={styles['readerModal']} onClick={e => e.stopPropagation()}>
            <div className={styles['readerHeader']}>
              <div className={styles['readerTitle']}>
                <BookOpen size={18} /><span>{readerContext.filename}</span>
                {readerContext.author && <span className={styles['readerAuthor']}> by {readerContext.author}</span>}
              </div>
              <div className={styles['readerActions']}>
                <button className={styles['actionBtn']} onClick={() => handleDownload(readerContext)}><Download size={16} /> Download</button>
                <button className={styles['closeBtn']} onClick={() => setReaderContext(null)}><X size={24} /></button>
              </div>
            </div>
            <div className={styles['readerBody']}>
              {isDjvuFile(readerContext.filename, readerContext.mimeType) ? (
                <DjvuViewer url={getItemStreamUrl(readerContext)} filename={readerContext.filename} />
              ) : isFb2File(readerContext.filename, readerContext.mimeType) ? (
                <Fb2Viewer url={getItemStreamUrl(readerContext)} />
              ) : readerContext.mimeType?.startsWith('application/epub') ? (
                <div className={styles['epubContainer']}><EpubViewer url={getItemStreamUrl(readerContext)} /></div>
              ) : readerContext.mimeType === 'application/pdf' ? (
                <PdfViewer url={getItemStreamUrl(readerContext)} />
              ) : (
                <div className={styles['noPreview']}>
                  <BookMarked size={64} style={{ opacity: 0.5, marginBottom: '16px' }} />
                  <p>Предпросмотр недоступен для этого формата</p>
                  <button className={styles['btnPrimary']} onClick={() => handleDownload(readerContext)}><Download size={16} /> Скачать для чтения</button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className={styles['fab']}>
        <button className={styles['fabMain']} onClick={() => fileInputRef.current?.click()} aria-label="Загрузить книгу"><Upload size={24} /></button>
      </div>

      <nav className={styles['mobileBottomNav']}>
        <Link href="/" className={styles['mobileNavItem']}><HardDrive size={22} /><span>Диск</span></Link>
        <Link href="/books" className={`${styles['mobileNavItem']} ${styles['mobileNavActive']}`}><BookOpen size={22} /><span>Библиотека</span></Link>
        <button className={styles['mobileNavItem']} onClick={() => setMobileMenuOpen(true)}><Menu size={22} /><span>Меню</span></button>
      </nav>
    </div>
  );
}
