'use client';

import { useEffect } from 'react';
import { AlertCircle } from 'lucide-react';
import './globals.css';

export default function GlobalError({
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
    <html lang="ru">
      <head>
        <title>Критическая ошибка — Unlimited Drive</title>
      </head>
      <body style={{ margin: 0, backgroundColor: '#141218', fontFamily: 'system-ui, sans-serif' }}>
        <div style={styles['root']}>
          <div style={styles['card']}>
            <AlertCircle size={56} style={styles['icon']} strokeWidth={1.5} />
            <h1 style={styles['heading']}>Критическая ошибка</h1>
            <p style={styles['description']}>
              {error.message || 'Приложение столкнулось с неожиданной ошибкой. Попробуйте перезагрузить страницу.'}
            </p>
            {error.digest && (
              <p style={styles['digest']}>
                Код ошибки:&nbsp;<code style={styles['code']}>{error.digest}</code>
              </p>
            )}
            <div style={styles['actions']}>
              <button style={styles['button']} onClick={unstable_retry}>
                Попробовать снова
              </button>
              <button
                style={{ ...styles['button'], ...styles['buttonSecondary'] }}
                onClick={() => (window.location.href = '/')}
              >
                На главную
              </button>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '100vh',
    width: '100%',
    backgroundColor: '#141218',
    padding: '24px',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '16px',
    padding: '48px',
    background: 'rgba(26, 28, 35, 0.9)',
    backdropFilter: 'blur(12px)',
    border: '1px solid rgba(255, 255, 255, 0.08)',
    borderRadius: '24px',
    maxWidth: '520px',
    width: '100%',
    textAlign: 'center',
  },
  icon: {
    color: '#B3261E',
    flexShrink: 0,
  },
  heading: {
    fontSize: '22px',
    fontWeight: 600,
    color: '#e6e0e9',
    margin: 0,
  },
  description: {
    fontSize: '14px',
    color: '#cac4d0',
    lineHeight: 1.6,
    margin: 0,
  },
  digest: {
    fontSize: '12px',
    color: '#cac4d0',
    margin: 0,
  },
  code: {
    fontFamily: 'monospace',
    fontSize: '11px',
    background: '#1d1b20',
    padding: '2px 6px',
    borderRadius: '4px',
    border: '1px solid rgba(255,255,255,0.1)',
  },
  actions: {
    display: 'flex',
    gap: '12px',
    flexWrap: 'wrap' as const,
    justifyContent: 'center',
    marginTop: '8px',
  },
  button: {
    padding: '10px 24px',
    borderRadius: '20px',
    background: '#3b82f6',
    color: '#fff',
    fontSize: '14px',
    fontWeight: 500,
    cursor: 'pointer',
    border: 'none',
    fontFamily: 'inherit',
  },
  buttonSecondary: {
    background: 'rgba(255,255,255,0.08)',
    color: '#e6e0e9',
  },
};
