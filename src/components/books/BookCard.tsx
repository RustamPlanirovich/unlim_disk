'use client';

import { BookOpen, Download, Info, Star, Trash2, User } from 'lucide-react';
import type { BookItem } from '@/lib/books/types';
import { formatSize, formatDate } from '@/lib/files/formatters';
import styles from '@/app/books/page.module.css';

interface BookCardProps {
  book: BookItem;
  viewMode: 'grid' | 'list';
  coverSizeClass: string;
  onDetail: (book: BookItem) => void;
  onReader: (book: BookItem) => void;
  onDownload: (book: BookItem) => void;
  /** Omitted when the session may not delete — then no button is drawn. */
  onDelete?: ((book: BookItem) => void) | undefined;
  /** Omitted when the session has no favourites section — then no star is drawn. */
  onToggleFavorite?: ((book: BookItem) => void) | undefined;
  isFavorite?: boolean | undefined;
  /**
   * Name of the disk this book is on, when the list spans more than one.
   *
   * Omitted for a single-disk library on purpose: a label that reads the same on
   * every card is noise, and the whole point of it is telling two apart.
   */
  diskName?: string | undefined;
  cover: React.ReactNode;
}

export default function BookCard({ book, viewMode, coverSizeClass, onDetail, onReader, onDownload, onDelete, onToggleFavorite, isFavorite, diskName, cover }: BookCardProps) {
  const favorite = isFavorite === true;
  return (
    // The whole card is the tap target on touch screens; the cover keeps the
    // focusable role so keyboards get one trigger, not one per card region.
    <div
      className={viewMode === 'grid' ? styles['bookCard'] : styles['bookListRow']}
      onClick={() => onDetail(book)}
    >
      {book.isBroken && (
        <div className={styles['brokenBookBadge']} title="Битый файл" aria-label="Битый файл">
          <span>!</span>
        </div>
      )}
      <div
        className={viewMode === 'grid' ? `${styles['bookCoverContainer']} ${coverSizeClass}` : styles['bookListCover']}
        role="button"
        tabIndex={0}
        aria-label={`Открыть сведения: ${book.filename}`}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onDetail(book); } }}
      >
        {cover}
      </div>

      <div className={styles['bookInfo']}>
        <div className={styles['bookTitle']}>{book.filename}</div>
        {book.author && (
          <div className={styles['bookAuthor']}>
            <User size={12} /> {book.author} {book.year ? `(${book.year})` : ''}
          </div>
        )}
        {book.description && (
          <div className={styles['bookDescription']}>
            {book.description.length > 100 ? book.description.substring(0, 100) + '...' : book.description}
          </div>
        )}
        <div className={styles['bookMeta']}>
          <span className={styles['bookSize']}>{formatSize(book.size || 0)}</span>
          {diskName ? <span className={styles['bookDisk']} title={`Диск: ${diskName}`}>{diskName}</span> : null}
          <span className={styles['bookDate']}>{formatDate(book.date)}</span>
        </div>
      </div>

      <div className={styles['actions']} onClick={e => e.stopPropagation()}>
        <button className={`${styles['actionBtn']} ${styles['readBtn']}`} onClick={() => onReader(book)} title="Читать" aria-label="Читать"><BookOpen size={16} /></button>
        <button className={`${styles['actionBtn']} ${styles['downloadBtn']}`} onClick={() => onDownload(book)} title="Скачать" aria-label="Скачать"><Download size={16} /></button>
        <button className={`${styles['actionBtn']} ${styles['infoBtn']}`} onClick={() => onDetail(book)} title="Подробнее" aria-label="Подробнее"><Info size={16} /></button>
        {onToggleFavorite !== undefined && (
          <button
            className={`${styles['actionBtn']} ${styles['favBtn']} ${favorite ? styles['favBtnActive'] : ''}`}
            onClick={() => onToggleFavorite(book)}
            title={favorite ? 'Убрать из избранного' : 'Добавить в избранное'}
            aria-pressed={favorite}
          >
            <Star size={16} fill={favorite ? 'currentColor' : 'none'} />
          </button>
        )}
        {onDelete && (
          <button className={`${styles['actionBtn']} ${styles['deleteBtn']}`} onClick={() => onDelete(book)} title="Удалить" aria-label="Удалить"><Trash2 size={16} /></button>
        )}
      </div>
    </div>
  );
}
