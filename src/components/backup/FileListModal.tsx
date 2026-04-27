'use client';

import { X } from 'lucide-react';
import styles from '@/app/backup/page.module.css';

interface FileEntry { filename: string; path: string; reason: string; }

interface FileListModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  files: FileEntry[];
}

export default function FileListModal({ open, onClose, title, files }: FileListModalProps) {
  if (!open) return null;
  return (
    <div className={styles['modalOverlay']} onClick={onClose}>
      <div className={styles['modal']} onClick={e => e.stopPropagation()}>
        <div className={styles['modalHeader']}>
          <h3>{title} ({files.length})</h3>
          <button className={styles['iconBtn']} onClick={onClose}><X size={18} /></button>
        </div>
        <div className={styles['modalBody']}>
          {files.map((f, i) => (
            <div key={i} className={styles['fileRow']}>
              <span className={styles['fileName']}>{f.path === '/' ? '' : f.path + '/'}{f.filename}</span>
              <span className={styles['fileReason']}>{f.reason}</span>
            </div>
          ))}
          {files.length === 0 && <p className={styles['empty']}>Нет файлов.</p>}
        </div>
      </div>
    </div>
  );
}
