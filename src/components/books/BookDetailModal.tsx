'use client';

import { X, BookOpen, Edit2, BookMarked, User, Calendar, Tag, Sparkles } from 'lucide-react';
import type { BookItem } from '@/lib/books/types';
import { CATEGORIES } from '@/lib/books/types';
import PdfCover from '@/components/viewers/PdfCover';
import EpubCover from '@/components/viewers/EpubCover';
import styles from '@/app/books/page.module.css';

interface MetaForm {
  filename: string;
  description: string;
  author: string;
  year: string;
  coverUrl: string;
  tags: string;
}

interface BookDetailModalProps {
  book: BookItem;
  metaForm: MetaForm;
  onMetaChange: (form: MetaForm) => void;
  onSave: () => void;
  onClose: () => void;
  onOpenReader: (book: BookItem) => void;
  onAssignCategory: (bookId: number, category: string) => void;
  onAiFill: () => void;
  aiLoading: boolean;
  cover: React.ReactNode;
}

export default function BookDetailModal({
  book, metaForm, onMetaChange, onSave, onClose, onOpenReader, onAssignCategory, onAiFill, aiLoading, cover,
}: BookDetailModalProps) {
  return (
    <div className={styles['uploadOverlay']} onClick={onClose}>
      <div className={styles['bookDetailModal']} onClick={e => e.stopPropagation()}>
        <div className={styles['bookDetailHeader']}>
          <h2>Сведения о книге</h2>
          <div className={styles['bookDetailHeaderActions']}>
            <button className={styles['btnSecondary']} onClick={onAiFill} disabled={aiLoading}>
              <Sparkles size={16} /> {aiLoading ? 'AI...' : 'Заполнить AI'}
            </button>
            <button className={styles['closeBtn']} onClick={onClose}><X size={24} /></button>
          </div>
        </div>

        <div className={styles['bookDetailContent']}>
          <div className={styles['bookDetailCover']}>{cover}</div>

          <div className={styles['bookMetaForm']}>
            <div>
              <label className={styles['formLabel']}><Tag size={14} /> Category</label>
              <select
                className={styles['inputField']}
                value={book.category || 'uncategorized'}
                onChange={e => onAssignCategory(book.id, e.target.value)}
              >
                {CATEGORIES.filter(c => c.id !== 'all').map(cat => (
                  <option key={cat.id} value={cat.id}>{cat.icon} {cat.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={styles['formLabel']}><BookMarked size={14} /> Название</label>
              <input className={styles['inputField']} value={metaForm.filename} onChange={e => onMetaChange({ ...metaForm, filename: e.target.value })} />
            </div>
            <div>
              <label className={styles['formLabel']}><User size={14} /> Автор</label>
              <input className={styles['inputField']} placeholder="например, Айзек Азимов" value={metaForm.author} onChange={e => onMetaChange({ ...metaForm, author: e.target.value })} />
            </div>
            <div>
              <label className={styles['formLabel']}><Calendar size={14} /> Год</label>
              <input className={styles['inputField']} placeholder="например, 1951" value={metaForm.year} onChange={e => onMetaChange({ ...metaForm, year: e.target.value })} />
            </div>
            <div>
              <label className={styles['formLabel']}><Tag size={14} /> Теги</label>
              <input className={styles['inputField']} placeholder="маркетинг, переговоры, стратегия" value={metaForm.tags} onChange={e => onMetaChange({ ...metaForm, tags: e.target.value })} />
            </div>
            <div>
              <label className={styles['formLabel']}>URL обложки</label>
              <input className={styles['inputField']} placeholder="https://..." value={metaForm.coverUrl} onChange={e => onMetaChange({ ...metaForm, coverUrl: e.target.value })} />
            </div>
            <div>
              <label className={styles['formLabel']}>Описание</label>
              <textarea className={styles['inputField']} rows={4} placeholder="Аннотация..." value={metaForm.description} onChange={e => onMetaChange({ ...metaForm, description: e.target.value })} />
            </div>
          </div>

          <div className={styles['bookDetailActions']}>
            <button className={styles['btnSecondary']} onClick={onClose}>Отмена</button>
            <button className={styles['btnPrimary']} onClick={() => onOpenReader(book)}><BookOpen size={16} /> Читать</button>
            <button className={styles['btnPrimary']} onClick={onSave}><Edit2 size={16} /> Сохранить</button>
          </div>
        </div>
      </div>
    </div>
  );
}
