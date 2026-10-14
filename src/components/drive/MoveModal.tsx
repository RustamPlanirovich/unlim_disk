'use client';

import { Folder } from 'lucide-react';
import type { MoveContext, DriveItem } from '@/lib/drive/types';
import { isBulkMoveContext } from '@/lib/drive/types';
import styles from '@/app/page.module.css';
import ModalOverlay from '@/components/common/ModalOverlay';

interface MoveModalProps {
  context: MoveContext;
  allPaths: string[];
  items: DriveItem[];
  onExecute: (path: string) => void;
  onClose: () => void;
}

/**
 * Whether `path` is the folder itself or somewhere below it — the destinations
 * a folder cannot be moved into. Compared on whole segments: a bare
 * `startsWith` also matched siblings sharing a prefix, so moving `/Books`
 * greyed out `/Books2`.
 */
function isSameOrInside(path: string, folderPath: string): boolean {
  return path === folderPath || path.startsWith(`${folderPath}/`);
}

export default function MoveModal({ context, allPaths, items, onExecute, onClose }: MoveModalProps) {
  return (
    <ModalOverlay className={styles['uploadOverlay']} onClose={onClose}>
      <div className={styles['moveModal']} role="dialog" aria-modal="true">
        <div style={{ borderBottom: '1px solid var(--md-sys-color-outline-variant)', paddingBottom: '16px', marginBottom: '16px', textAlign: 'left' }}>
          <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>
            {isBulkMoveContext(context) ? 'Переместить элементы' : 'Переместить элемент'}
          </h2>
          <p style={{ color: 'var(--md-sys-color-on-surface-variant)', fontSize: '0.9rem', marginTop: '4px' }}>
            {isBulkMoveContext(context)
              ? `Перемещение ${context.ids.length} элементов`
              : `Выберите папку назначения для ${context.type === 'folder' ? context.name : context.filename}`
            }
          </p>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '300px', overflowY: 'auto', paddingRight: '8px' }}>
          {allPaths.map(path => {
            let isInvalid = false;
            if (isBulkMoveContext(context)) {
              const itemsToMove = items.filter(i => context.ids.includes(i.id) && i.type === 'folder');
              isInvalid = itemsToMove.some(folder => {
                const folderPath = folder.path === '/' ? `/${folder.name}` : `${folder.path}/${folder.name}`;
                return isSameOrInside(path, folderPath);
              });
            } else if (context.type === 'folder') {
              const folderPath = context.path === '/' ? `/${context.name}` : `${context.path}/${context.name}`;
              isInvalid = isSameOrInside(path, folderPath);
            }
            return (
              <div
                key={path}
                className={`${styles['movePathItem']} ${isInvalid ? styles['movePathDisabled'] : ''}`}
                onClick={() => !isInvalid && onExecute(path)}
                style={{ cursor: isInvalid ? 'not-allowed' : 'pointer', opacity: isInvalid ? 0.5 : 1 }}
              >
                <Folder size={18} style={{ display: 'inline', marginRight: '12px', verticalAlign: 'text-bottom', color: 'var(--md-sys-color-primary)' }} />
                <span style={{ fontWeight: 500 }}>{path === '/' ? 'Мой диск (корень)' : path}</span>
                {isInvalid && <span style={{ marginLeft: 'auto', color: 'var(--md-sys-color-error)', fontSize: '0.85rem' }}>Недопустимо</span>}
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid var(--md-sys-color-outline-variant)' }}>
          <button className={styles['modalBtnSecondary']} onClick={onClose}>Отмена</button>
        </div>
      </div>
    </ModalOverlay>
  );
}
