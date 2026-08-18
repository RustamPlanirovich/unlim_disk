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
  onDelete: (book: BookItem) => void;
  /** Omitted when the session has no favourites section — then no star is drawn. */
  onToggleFavorite?: ((book: BookItem) => void) | undefined;
  isFavorite?: boolean | undefined;
  cover: React.ReactNode;
}

export default function BookCard({ book, viewMode, coverSizeClass, onDetail, onReader, onDownload, onDelete, onToggleFavorite, isFavorite, cover }: BookCardProps) {
  const favorite = isFavorite === true;
  return (
    <div className={viewMode === 'grid' ? styles['bookCard'] : styles['bookListRow']}>
      {book.isBroken && (
        <div className={styles['brokenBookBadge']} title="Битый файл" aria-label="Битый файл">
          <span>!</span>
        </div>
      )}
      <div
        className={viewMode === 'grid' ? `${styles['bookCoverContainer']} ${coverSizeClass}` : styles['bookListCover']}
        onClick={() => onDetail(book)}
      >
        {cover}
      </div>

      <div className={styles['bookInfo']}>
        <div className={styles['bookTitle']} onClick={() => onDetail(book)}>{book.filename}</div>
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
          <span className={styles['bookDate']}>{formatDate(book.date)}</span>
        </div>
      </div>

      <div className={styles['actions']} onClick={e => e.stopPropagation()}>
        <button className={styles['actionBtn']} onClick={() => onReader(book)} title="Читать"><BookOpen size={16} /></button>
        <button className={styles['actionBtn']} onClick={() => onDownload(book)} title="Скачать"><Download size={16} /></button>
        <button className={styles['actionBtn']} onClick={() => onDetail(book)} title="Подробнее"><Info size={16} /></button>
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
        <button className={styles['actionBtn']} onClick={() => onDelete(book)} title="Удалить"><Trash2 size={16} /></button>
      </div>
    </div>
  );
}
