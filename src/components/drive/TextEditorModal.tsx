'use client';

import { X, Copy, Download, Share2, Save } from 'lucide-react';
import type { DriveItem } from '@/lib/drive/types';
import styles from '@/app/page.module.css';
import ModalOverlay from '@/components/common/ModalOverlay';

interface TextForm { filename: string; content: string; }

interface TextEditorModalProps {
  currentPath: string;
  editingTextFile: DriveItem | null;
  textEditorLoading: boolean;
  textEditorSaving: boolean;
  textEditorError: string | null;
  savedTextFileId: number | null;
  textForm: TextForm;
  setTextForm: (form: TextForm) => void;
  setSavedTextFileId: (id: number | null) => void;
  setTextEditorError: (err: string | null) => void;
  onClose: () => void;
  onSave: () => void;
  onDownload: () => void;
  onShare: () => void;
  onCopyLink: () => void;
  isAdmin?: boolean;
  canShare?: boolean;
}

export default function TextEditorModal({
  currentPath, editingTextFile, textEditorLoading, textEditorSaving, textEditorError,
  savedTextFileId, textForm, setTextForm, setSavedTextFileId, setTextEditorError,
  onClose, onSave, onDownload, onShare, onCopyLink, isAdmin = true, canShare = true,
}: TextEditorModalProps) {
  return (
    <ModalOverlay className={styles['uploadOverlay']} onClose={onClose}>
      <div className={styles['textEditorModal']} role="dialog" aria-modal="true">
        <div className={styles['textEditorHeader']}>
          <div>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{editingTextFile ? (isAdmin ? 'Редактировать файл' : 'Просмотр файла') : 'Новый текстовый файл'}</h2>
            <p style={{ color: 'var(--md-sys-color-on-surface-variant)', fontSize: '0.9rem', marginTop: '4px' }}>
              {editingTextFile
                ? `${isAdmin ? 'Редактирование' : 'Просмотр'}: ${editingTextFile.filename || 'текстовый файл'}`
                : `Создать .txt файл в ${currentPath === '/' ? 'корне' : currentPath}`}
            </p>
          </div>
          <button className={styles['viewerCloseBtn']} onClick={onClose}><X size={20} /></button>
        </div>

        <div className={styles['textEditorBody']}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface)', fontSize: '0.9rem', fontWeight: 500 }}>Имя файла</label>
            <input
              className={styles['inputField']}
              placeholder="заметка.txt"
              value={textForm.filename}
              onChange={(e) => isAdmin && setTextForm({ ...textForm, filename: e.target.value })}
              readOnly={!isAdmin}
            />
          </div>

          <div className={styles['textEditorMetaRow']}>
            <div className={styles['textEditorMetaChip']}>Путь: {editingTextFile?.path || currentPath}</div>
            <div className={styles['textEditorMetaChip']}>Размер: {new Blob([textForm.content]).size} Б</div>
            {savedTextFileId && isAdmin && <div className={styles['textEditorMetaChip']}>Сохранено</div>}
          </div>

          {textEditorLoading ? (
            <div className={styles['textPreviewStatus']}>Загрузка файла...</div>
          ) : (
            <textarea
              className={styles['textEditorTextarea']}
              placeholder={isAdmin ? "Начните вводить текст..." : "Текст отсутствует"}
              value={textForm.content}
              onChange={(e) => {
                if (!isAdmin) return;
                setSavedTextFileId(null);
                setTextEditorError(null);
                setTextForm({ ...textForm, content: e.target.value });
              }}
              readOnly={!isAdmin}
            />
          )}

          {textEditorError && <div className={styles['textEditorError']}>{textEditorError}</div>}

          {savedTextFileId && canShare && (
            <div className={styles['textEditorShareRow']}>
              <span className={styles['textEditorShareLabel']}>Публичная ссылка готова</span>
              <button className={styles['modalBtnSecondary']} onClick={onCopyLink}>
                <Copy size={16} /> Копировать ссылку
              </button>
            </div>
          )}
        </div>

        <div className={styles['textEditorActions']}>
          <button className={styles['modalBtnSecondary']} onClick={onDownload}>
            <Download size={16} /> Скачать
          </button>
          {canShare && (
            <button className={styles['modalBtnSecondary']} onClick={onShare}>
              <Share2 size={16} /> Поделиться
            </button>
          )}
          <button className={styles['modalBtnSecondary']} onClick={onClose}>
            {isAdmin ? 'Отмена' : 'Закрыть'}
          </button>
          {isAdmin && (
            <button className={styles['modalBtn']} onClick={onSave} disabled={textEditorSaving}>
              <Save size={16} /> {textEditorSaving ? 'Сохранение...' : 'Сохранить'}
            </button>
          )}
        </div>
      </div>
    </ModalOverlay>
  );
}
