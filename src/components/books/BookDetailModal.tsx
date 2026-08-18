'use client';

import { useState } from 'react';
import { X, BookOpen, Edit2, BookMarked, User, Calendar, Tag, Sparkles, AlertTriangle, Plus } from 'lucide-react';
import type { BookCategory, BookItem } from '@/lib/books/types';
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

/** Sentinel option that opens the "new category" form instead of assigning. */
const NEW_CATEGORY_VALUE = '__new-category__';

interface BookDetailModalProps {
  book: BookItem;
  /** Built-in categories plus the user's own, without the "all" pseudo-row. */
  categories: BookCategory[];
  /** Creates the category server-side and returns it, or null if it failed. */
  onCreateCategory: (name: string) => Promise<BookCategory | null>;
  metaForm: MetaForm;
  onMetaChange: (form: MetaForm) => void;
  onSave: () => void | Promise<void>;
  onClose: () => void;
  hasChanges: boolean;
  confirmCloseOpen: boolean;
  onDismissCloseConfirm: () => void;
  onDiscardChanges: () => void;
  onOpenReader: (book: BookItem) => void;
  onAssignCategory: (bookId: number, category: string) => void;
  onToggleBroken: (book: BookItem) => void | Promise<void>;
  onAiFill: () => void;
  /** AI-fill writes metadata through an admin-only endpoint, so plain users never see the button. */
  canAiFill: boolean;
  saving: boolean;
  aiLoading: boolean;
  aiError: string;
  aiFillState: 'success' | 'error' | null;
  cover: React.ReactNode;
}

export default function BookDetailModal({
  book, categories, onCreateCategory, metaForm, onMetaChange, onSave, onClose, hasChanges, confirmCloseOpen, onDismissCloseConfirm, onDiscardChanges, onOpenReader, onAssignCategory, onToggleBroken, onAiFill, canAiFill, saving, aiLoading, aiError, aiFillState, cover,
}: BookDetailModalProps) {
  const [newCategoryOpen, setNewCategoryOpen] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryError, setNewCategoryError] = useState('');
  const [creatingCategory, setCreatingCategory] = useState(false);

  const closeNewCategory = () => {
    setNewCategoryOpen(false);
    setNewCategoryName('');
    setNewCategoryError('');
  };

  const submitNewCategory = async () => {
    const name = newCategoryName.trim();
    if (!name) {
      setNewCategoryError('Введите название категории');
      return;
    }
    setCreatingCategory(true);
    setNewCategoryError('');
    const category = await onCreateCategory(name);
    setCreatingCategory(false);
    if (!category) {
      setNewCategoryError('Не удалось создать категорию');
      return;
    }
    onAssignCategory(book.id, category.id);
    closeNewCategory();
  };

  const modalClassName = [
    styles['bookDetailModal'] ?? '',
    aiFillState === 'success' ? styles['bookDetailModalAiSuccess'] ?? '' : '',
    aiFillState === 'error' ? styles['bookDetailModalAiError'] ?? '' : '',
  ].filter((className): className is string => className.length > 0).join(' ');

  return (
    <div className={styles['uploadOverlay']} onClick={onClose}>
      <div className={modalClassName} onClick={e => e.stopPropagation()}>
        <div className={styles['bookDetailHeader']}>
          <h2>Сведения о книге</h2>
          <div className={styles['bookDetailHeaderActions']}>
            {canAiFill && (
              <button
                className={styles['bookHeaderActionBtn']}
                onClick={onAiFill}
                disabled={aiLoading}
                title="Заполнить AI"
                aria-label="Заполнить AI"
              >
                <Sparkles size={18} />
              </button>
            )}
            <button
              className={`${styles['bookHeaderActionBtn']} ${book.isBroken ? styles['brokenBookBtnActive'] : ''}`}
              onClick={() => onToggleBroken(book)}
              disabled={saving}
              title={book.isBroken ? 'Снять отметку битого файла' : 'Отметить как битый файл'}
              aria-label={book.isBroken ? 'Снять отметку битого файла' : 'Отметить как битый файл'}
            >
              <AlertTriangle size={16} fill={book.isBroken ? 'currentColor' : 'none'} />
            </button>
            <button className={styles['closeBtn']} onClick={onClose}><X size={24} /></button>
          </div>
        </div>
        {aiError && <div className={styles['bookDetailError']}>{aiError}</div>}

        <div className={styles['bookDetailContent']}>
          <div className={styles['bookDetailCover']}>{cover}</div>

          <div className={styles['bookMetaForm']}>
            <div>
              <label className={styles['formLabel']}><Tag size={14} /> Category</label>
              <select
                className={styles['inputField']}
                value={book.category || 'uncategorized'}
                onChange={e => {
                  if (e.target.value === NEW_CATEGORY_VALUE) {
                    setNewCategoryError('');
                    setNewCategoryOpen(true);
                    return;
                  }
                  onAssignCategory(book.id, e.target.value);
                }}
              >
                {categories.map(cat => (
                  <option key={cat.id} value={cat.id}>{cat.icon} {cat.name}</option>
                ))}
                <option value={NEW_CATEGORY_VALUE}>➕ Новая категория…</option>
              </select>
              {newCategoryOpen && (
                <div className={styles['newCategoryForm']}>
                  <input
                    className={styles['inputField']}
                    placeholder="Название категории"
                    value={newCategoryName}
                    autoFocus
                    maxLength={40}
                    onChange={e => setNewCategoryName(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') { e.preventDefault(); void submitNewCategory(); }
                      if (e.key === 'Escape') { e.preventDefault(); closeNewCategory(); }
                    }}
                  />
                  <div className={styles['newCategoryFormActions']}>
                    <button className={styles['btnSecondary']} onClick={closeNewCategory} disabled={creatingCategory}>Отмена</button>
                    <button className={styles['btnPrimary']} onClick={() => void submitNewCategory()} disabled={creatingCategory}>
                      <Plus size={16} /> {creatingCategory ? 'Создание...' : 'Создать'}
                    </button>
                  </div>
                  {newCategoryError && <div className={styles['bookDetailError']}>{newCategoryError}</div>}
                </div>
              )}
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
            <button className={styles['btnPrimary']} onClick={onSave} disabled={saving}>
              <Edit2 size={16} /> {saving ? 'Сохранение...' : 'Сохранить'}
            </button>
          </div>
        </div>
      </div>

      {confirmCloseOpen && hasChanges && (
        <div className={styles['confirmDialogOverlay']} onClick={onDismissCloseConfirm}>
          <div className={styles['confirmDialog']} role="dialog" aria-modal="true" aria-labelledby="book-unsaved-title" onClick={e => e.stopPropagation()}>
            <h3 id="book-unsaved-title">Сохранить изменения?</h3>
            <p>В сведения о книге внесены изменения. Сохраните их перед закрытием или закройте без сохранения.</p>
            <div className={styles['confirmDialogActions']}>
              <button className={styles['btnSecondary']} onClick={onDismissCloseConfirm}>Продолжить редактирование</button>
              <button className={styles['btnSecondary']} onClick={onDiscardChanges}>Не сохранять</button>
              <button className={styles['btnPrimary']} onClick={onSave} disabled={saving}>
                <Edit2 size={16} /> {saving ? 'Сохранение...' : 'Сохранить'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
