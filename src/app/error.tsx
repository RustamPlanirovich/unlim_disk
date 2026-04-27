'use client';

import { useEffect } from 'react';
import { AlertCircle } from 'lucide-react';

export default function Error({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div style={styles['root']}>
      <div style={styles['card']}>
        <AlertCircle size={48} style={styles['icon']} strokeWidth={1.5} />
        <h1 style={styles['heading']}>Что-то пошло не так</h1>
        <p style={styles['description']}>
          {error.message || 'Произошла непредвиденная ошибка.'}
        </p>
        {error.digest && (
          <p style={styles['digest']}>
            Код ошибки:&nbsp;<code style={styles['code']}>{error.digest}</code>
          </p>
        )}
        <button style={styles['button']} onClick={unstable_retry}>
          Попробовать снова
        </button>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '100vh',
    width: '100%',
    backgroundColor: 'var(--background-dark)',
    padding: '24px',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '16px',
    padding: '40px 48px',
    background: 'var(--glass-bg)',
    backdropFilter: 'blur(12px)',
    border: '1px solid var(--glass-border)',
    borderRadius: '24px',
    maxWidth: '480px',
    width: '100%',
    textAlign: 'center',
  },
  icon: {
    color: 'var(--md-sys-color-error)',
    flexShrink: 0,
  },
  heading: {
    fontSize: '20px',
    fontWeight: 600,
    color: 'var(--text-main)',
    margin: 0,
  },
  description: {
    fontSize: '14px',
    color: 'var(--text-muted)',
    lineHeight: 1.6,
    margin: 0,
  },
  digest: {
    fontSize: '12px',
    color: 'var(--text-muted)',
    margin: 0,
  },
  code: {
    fontFamily: 'var(--font-geist-mono), monospace',
    fontSize: '11px',
    background: 'var(--surface-dark)',
    padding: '2px 6px',
    borderRadius: '4px',
    border: '1px solid var(--border-color)',
  },
  button: {
    marginTop: '8px',
    padding: '10px 24px',
    borderRadius: '20px',
    background: 'var(--primary-accent)',
    color: '#fff',
    fontSize: '14px',
    fontWeight: 500,
    cursor: 'pointer',
    border: 'none',
    fontFamily: 'inherit',
    transition: 'opacity 0.15s ease',
  },
};
