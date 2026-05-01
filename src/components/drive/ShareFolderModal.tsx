'use client';

import { Share2, Copy } from 'lucide-react';
import type { DriveItem } from '@/lib/drive/types';
import styles from '@/app/page.module.css';

interface ShareFolderModalProps {
  context: DriveItem;
  ttl: string;
  url: string | null;
  loading: boolean;
  copied: boolean;
  error: string | null;
  onTtlChange: (ttl: string) => void;
  onGenerate: () => void;
  onCopy: () => void;
  onClose: () => void;
}

export default function ShareFolderModal({
  context, ttl, url, loading, copied, error, onTtlChange, onGenerate, onCopy, onClose,
}: ShareFolderModalProps) {
  const isFile = context.type === 'file';
  const itemName = isFile ? context.filename : context.name;

  return (
    <div className={styles['uploadOverlay']} onClick={onClose}>
      <div className={styles['metadataModal']} onClick={e => e.stopPropagation()}>
        <div style={{ borderBottom: '1px solid #333', paddingBottom: '16px', marginBottom: '16px' }}>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>Поделиться {isFile ? 'файлом' : 'папкой'}</h2>
          <p style={{ color: '#888', fontSize: '0.9rem', marginTop: '4px' }}>{itemName}</p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Срок действия ссылки</label>
            <select
              className={styles['inputField']}
              value={ttl}
              onChange={e => onTtlChange(e.target.value)}
            >
              <option value="1h">1 час</option>
              <option value="1d">1 день</option>
              <option value="2d">2 дня</option>
              <option value="7d">7 дней</option>
              <option value="30d">30 дней</option>
            </select>
          </div>

          {error && <div className={styles['textEditorError']} style={{ marginBottom: '8px' }}>{error}</div>}

          {url && (
            <div>
              <label style={{ display: 'block', marginBottom: '8px', color: '#ccc', fontSize: '0.9rem', fontWeight: 500 }}>Публичная ссылка</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  className={styles['inputField']}
                  value={url}
                  readOnly
                  style={{ flex: 1, cursor: 'text' }}
                  onFocus={e => e.target.select()}
                />
                <button className={styles['modalBtn']} onClick={onCopy} style={{ whiteSpace: 'nowrap' }}>
                  <Copy size={16} /> {copied ? 'Скопировано!' : 'Копировать'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid #333' }}>
          <button className={styles['modalBtnSecondary']} onClick={onClose}>Закрыть</button>
          <button className={styles['modalBtn']} onClick={onGenerate} disabled={loading}>
            <Share2 size={16} /> {loading ? 'Генерация...' : 'Создать ссылку'}
          </button>
        </div>
      </div>
    </div>
  );
}
