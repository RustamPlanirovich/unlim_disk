import Link from 'next/link';
import { FileQuestion } from 'lucide-react';

export default function NotFound() {
  return (
    <div style={styles['root']}>
      <div style={styles['card']}>
        <FileQuestion size={48} style={styles['icon']} strokeWidth={1.5} />
        <h1 style={styles['heading']}>Страница не найдена</h1>
        <p style={styles['description']}>
          Запрошенная страница не существует или была перемещена.
        </p>
        <Link href="/" style={styles['button']}>
          На главную
        </Link>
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
    color: 'var(--text-muted)',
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
  button: {
    marginTop: '8px',
    padding: '10px 24px',
    borderRadius: '20px',
    background: 'var(--primary-accent)',
    color: '#fff',
    fontSize: '14px',
    fontWeight: 500,
    textDecoration: 'none',
    display: 'inline-block',
    fontFamily: 'inherit',
  },
};
