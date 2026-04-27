"use client";

import styles from "@/app/page.module.css";

export default function Toast({ message, type }: { message: string; type: 'info' | 'success' | 'error' }) {
  const className = type === 'success' ? styles['noticeSuccess'] : type === 'error' ? styles['noticeError'] : styles['noticeInfo'];
  return <div className={`${styles['notice']} ${className}`}>{message}</div>;
}
