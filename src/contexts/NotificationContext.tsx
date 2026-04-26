"use client";

import { createContext, useContext, useCallback, useRef, useState } from "react";

export type NoticeType = 'info' | 'success' | 'error';

interface Notice {
  id: number;
  message: string;
  type: NoticeType;
}

interface NotificationContextValue {
  pushNotice: (message: string, type?: NoticeType) => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

let idCounter = 0;

export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const pushNotice = useCallback((message: string, type: NoticeType = 'info') => {
    const id = ++idCounter;
    setNotices(prev => [...prev, { id, message, type }]);
    const t = setTimeout(() => {
      setNotices(prev => prev.filter(n => n.id !== id));
      timers.current.delete(id);
    }, 2800);
    timers.current.set(id, t);
  }, []);

  return (
    <NotificationContext.Provider value={{ pushNotice }}>
      {children}
      <div style={{ position: 'fixed', top: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 120, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, pointerEvents: 'none' }}>
        {notices.map(n => (
          <ToastItem key={n.id} notice={n} />
        ))}
      </div>
    </NotificationContext.Provider>
  );
}

function ToastItem({ notice }: { notice: Notice }) {
  const base: React.CSSProperties = {
    minWidth: 280,
    maxWidth: 'min(92vw, 560px)',
    padding: '12px 16px',
    borderRadius: 999,
    boxShadow: '0 12px 32px rgba(0,0,0,0.25)',
    backdropFilter: 'blur(20px)',
    WebkitBackdropFilter: 'blur(20px)',
    textAlign: 'center',
    fontWeight: 600,
    fontSize: '0.9rem',
    pointerEvents: 'auto',
    animation: 'toastIn 0.25s cubic-bezier(0.16,1,0.3,1)',
  };

  const typeStyle: React.CSSProperties =
    notice.type === 'success'
      ? { background: 'color-mix(in srgb, var(--md-sys-color-primary-container) 65%, transparent)', border: '1px solid color-mix(in srgb, var(--md-sys-color-primary) 30%, transparent)', color: 'var(--md-sys-color-on-primary-container)' }
      : notice.type === 'error'
      ? { background: 'color-mix(in srgb, var(--md-sys-color-error-container) 65%, transparent)', border: '1px solid color-mix(in srgb, var(--md-sys-color-error) 30%, transparent)', color: 'var(--md-sys-color-on-error-container)' }
      : { background: 'color-mix(in srgb, var(--md-sys-color-surface) 78%, transparent)', border: '1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 35%, transparent)', color: 'var(--md-sys-color-on-surface)' };

  return <div style={{ ...base, ...typeStyle }}>{notice.message}</div>;
}

export function useNotification() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotification must be used within NotificationProvider');
  return ctx;
}
