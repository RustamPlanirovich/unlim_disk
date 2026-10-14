"use client";

import { useEffect, useId, useRef, type ReactNode } from 'react';
import ModalOverlay from '@/components/common/ModalOverlay';
import styles from './Dialog.module.css';

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  /** Paints the confirm button as destructive. */
  danger?: boolean;
  /** The caller closes the dialog and runs the action; the dialog only asks. */
  onConfirm: () => void;
  onClose: () => void;
}

/** A yes/no question in a modal; the replacement for `window.confirm`. */
export default function ConfirmDialog({
  title, message, confirmLabel, danger = false, onConfirm, onClose,
}: ConfirmDialogProps): React.JSX.Element {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Initial focus on the harmless choice: an Enter pressed out of habit must
    // not delete anything.
    cancelRef.current?.focus();
    return () => { previous?.focus(); };
  }, []);

  return (
    <ModalOverlay className={styles['overlay']} onClose={onClose}>
      <div
        className={styles['dialog']}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
      >
        <h2 id={titleId} className={styles['title']}>{title}</h2>
        <div id={messageId} className={styles['message']}>{message}</div>
        <div className={styles['actions']}>
          <button ref={cancelRef} type="button" className={styles['btn']} onClick={onClose}>Отмена</button>
          <button type="button" className={danger ? styles['btnDanger'] : styles['btnPrimary']} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
