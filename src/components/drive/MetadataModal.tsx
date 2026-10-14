'use client';

import type { DriveItem } from '@/lib/drive/types';
import styles from '@/app/page.module.css';
import ModalOverlay from '@/components/common/ModalOverlay';

interface MetaForm {
  description: string;
  author: string;
  year: string;
  coverUrl: string;
  filename: string;
  tags: string;
}

interface MetadataModalProps {
  context: DriveItem;
  metaForm: MetaForm;
  onMetaChange: (form: MetaForm) => void;
  onSave: () => void;
  onClose: () => void;
}

export default function MetadataModal({ context, metaForm, onMetaChange, onSave, onClose }: MetadataModalProps) {
  return (
    <ModalOverlay className={styles['uploadOverlay']} onClose={onClose}>
      <div className={styles['metadataModal']} role="dialog" aria-modal="true">
        <div style={{ borderBottom: '1px solid var(--md-sys-color-outline-variant)', paddingBottom: '16px', marginBottom: '16px' }}>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>Информация о файле</h2>
          <p style={{ color: 'var(--md-sys-color-on-surface-variant)', fontSize: '0.9rem', marginTop: '4px' }}>Редактировать метаданные файла.</p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', textAlign: 'left' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface)', fontSize: '0.9rem', fontWeight: 500 }}>Имя файла / Название</label>
            <input
              className={styles['inputField']} placeholder="например, Foundation.pdf"
              value={metaForm.filename} onChange={e => onMetaChange({ ...metaForm, filename: e.target.value })}
            />
          </div>

          {context.type === 'file' && (
            <div className={styles['metadataGrid']}>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface)', fontSize: '0.9rem', fontWeight: 500 }}>Автор</label>
                <input
                  className={styles['inputField']} placeholder="например, Айзек Азимов"
                  value={metaForm.author} onChange={e => onMetaChange({ ...metaForm, author: e.target.value })}
                />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface)', fontSize: '0.9rem', fontWeight: 500 }}>Год издания</label>
                <input
                  className={styles['inputField']} placeholder="например, 1951"
                  value={metaForm.year} onChange={e => onMetaChange({ ...metaForm, year: e.target.value })}
                />
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface)', fontSize: '0.9rem', fontWeight: 500 }}>URL обложки</label>
                <input
                  className={styles['inputField']} placeholder="https://..."
                  value={metaForm.coverUrl} onChange={e => onMetaChange({ ...metaForm, coverUrl: e.target.value })}
                />
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface)', fontSize: '0.9rem', fontWeight: 500 }}>Теги</label>
                <input
                  className={styles['inputField']} placeholder="маркетинг, переговоры, стратегия"
                  value={metaForm.tags} onChange={e => onMetaChange({ ...metaForm, tags: e.target.value })}
                />
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface)', fontSize: '0.9rem', fontWeight: 500 }}>Описание / Аннотация</label>
                <textarea
                  className={styles['inputField']} placeholder="Краткое содержание..." rows={4}
                  style={{ resize: 'vertical' }}
                  value={metaForm.description} onChange={e => onMetaChange({ ...metaForm, description: e.target.value })}
                />
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid var(--md-sys-color-outline-variant)' }}>
          <button className={styles['modalBtnSecondary']} onClick={onClose}>Отмена</button>
          <button className={styles['modalBtn']} onClick={onSave}>Сохранить</button>
        </div>
      </div>
    </ModalOverlay>
  );
}
