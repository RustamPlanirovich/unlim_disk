"use client";

import { useEffect, useId, useRef, useState } from 'react';
import ModalOverlay from '@/components/common/ModalOverlay';
import { validateItemName } from '@/components/common/validateItemName';
import styles from './Dialog.module.css';

interface NameInputDialogProps {
  title: string;
  label: string;
  submitLabel: string;
  initialValue?: string;
  /**
   * Called with the trimmed name. Resolves to true when the job is done (the
   * caller closes the dialog), false to keep it open: after a refusal from the
   * server the user corrects the name instead of typing it again.
   */
  onSubmit: (name: string) => Promise<boolean>;
  onClose: () => void;
}

/** Asks for a single file or folder name; the replacement for `window.prompt`. */
export default function NameInputDialog({
  title, label, submitLabel, initialValue = '', onSubmit, onClose,
}: NameInputDialogProps): React.JSX.Element {
  const [value, setValue] = useState(initialValue);
  // The error is shown only once the user has typed or tried to submit, so an
  // empty "new folder" dialog does not open already red.
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const inputId = useId();
  const errorId = useId();

  const validationError = validateItemName(value);
  const showError = touched && validationError !== null;

  useEffect(() => {
    // Focus goes back to whatever opened the dialog, so keyboard users are not
    // dropped at the top of the page when it closes.
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const input = inputRef.current;
    if (input !== null) {
      input.focus();
      input.select();
    }
    return () => { previous?.focus(); };
  }, []);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (validationError !== null || busy) return;
    setBusy(true);
    let done = false;
    try {
      done = await onSubmit(value.trim());
    } finally {
      if (!done) setBusy(false);
    }
  };

  return (
    <ModalOverlay className={styles['overlay']} onClose={onClose}>
      <div className={styles['dialog']} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId} className={styles['title']}>{title}</h2>
        <form className={styles['form']} onSubmit={event => { void handleSubmit(event); }} noValidate>
          <div className={styles['field']}>
            <label htmlFor={inputId} className={styles['label']}>{label}</label>
            <input
              id={inputId}
              ref={inputRef}
              className={showError ? styles['inputInvalid'] : styles['input']}
              type="text"
              value={value}
              onChange={event => { setValue(event.target.value); setTouched(true); }}
              readOnly={busy}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={showError}
              aria-describedby={showError ? errorId : undefined}
            />
            {showError && <p id={errorId} className={styles['error']} role="alert">{validationError}</p>}
          </div>
          <div className={styles['actions']}>
            <button type="button" className={styles['btn']} onClick={onClose}>Отмена</button>
            <button type="submit" className={styles['btnPrimary']} disabled={busy || showError} aria-busy={busy}>
              {submitLabel}
            </button>
          </div>
        </form>
      </div>
    </ModalOverlay>
  );
}
