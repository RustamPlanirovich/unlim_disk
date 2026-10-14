"use client";

import { useEffect, useRef, type ReactNode } from 'react';

interface ModalOverlayProps {
  className?: string | undefined;
  onClose: () => void;
  /** Escape closes the dialog too. On by default. */
  closeOnEscape?: boolean;
  children: ReactNode;
}

/**
 * The backdrop of a modal: a click on it closes the dialog.
 *
 * "A click on it" means pressed *and* released on the backdrop. A plain onClick
 * also fires when a drag starts inside the dialog and ends outside — selecting
 * text in a textarea, say — because the click lands on the element both points
 * share, which is the backdrop. That closed the dialog and threw away whatever
 * had been typed.
 */
export default function ModalOverlay({ className, onClose, closeOnEscape = true, children }: ModalOverlayProps): React.JSX.Element {
  const pressedOnBackdrop = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!closeOnEscape) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [closeOnEscape]);

  return (
    <div
      className={className}
      role="presentation"
      onMouseDown={event => { pressedOnBackdrop.current = event.target === event.currentTarget; }}
      onClick={event => {
        // Nothing inside a dialog is a click on the page behind it.
        event.stopPropagation();
        if (pressedOnBackdrop.current && event.target === event.currentTarget) onClose();
        pressedOnBackdrop.current = false;
      }}
    >
      {children}
    </div>
  );
}
