"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRebuild } from "@/contexts/RebuildContext";
import { AlertTriangle, RefreshCw, X } from "lucide-react";

const bannerStyle: React.CSSProperties = {
  position: "fixed",
  top: 0,
  left: 0,
  right: 0,
  zIndex: 999,
  padding: "6px 16px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  fontSize: "0.85rem",
  fontWeight: 500,
};

export default function RebuildIndicator() {
  const { rebuilding, status } = useRebuild();
  // The clock for the elapsed time. The status no longer changes identity on
  // every poll, so the banner has to tick on its own.
  const [now, setNow] = useState(() => Date.now());
  // Which interrupted rebuild the admin closed the notice for: a different one
  // (another disk, or the same one dying again later) shows it again.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!rebuilding) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [rebuilding]);

  if (rebuilding) {
    const elapsed = status.startedAt !== null
      ? Math.max(0, Math.floor((now - status.startedAt) / 1000))
      : 0;
    const minutes = Math.floor(elapsed / 60);
    const seconds = elapsed % 60;
    const elapsedStr = minutes > 0 ? `${minutes}м ${seconds}с` : `${seconds}с`;

    return (
      <div
        role="status"
        style={{
          ...bannerStyle,
          background: "color-mix(in srgb, var(--md-sys-color-tertiary-container) 85%, transparent)",
          borderBottom: "1px solid color-mix(in srgb, var(--md-sys-color-tertiary) 30%, transparent)",
          color: "var(--md-sys-color-on-tertiary-container)",
        }}
      >
        <RefreshCw
          size={14}
          aria-hidden="true"
          style={{ animation: "spin 1.2s linear infinite" }}
        />
        <span>Переиндексация диска... {elapsedStr}</span>
      </div>
    );
  }

  // A rebuild that died half way leaves a partial index and holds back the
  // disk's index snapshots until it is resumed — nothing on screen said so.
  const interruptedKey = status.interrupted ? `${status.groupId}:${status.startedAt ?? ''}` : null;
  if (interruptedKey === null || interruptedKey === dismissedKey) return null;

  return (
    <div
      role="alert"
      style={{
        ...bannerStyle,
        flexWrap: "wrap",
        background: "color-mix(in srgb, var(--md-sys-color-error-container) 90%, transparent)",
        borderBottom: "1px solid color-mix(in srgb, var(--md-sys-color-error) 30%, transparent)",
        color: "var(--md-sys-color-on-error-container)",
      }}
    >
      <AlertTriangle size={14} aria-hidden="true" />
      <span>
        Переиндексация диска{status.groupId !== '' ? ` ${status.groupId}` : ''} прервалась на середине — индекс неполный.
        Возобновите её: «Перестроить индекс» в мастере восстановления на странице{' '}
        <Link href="/backup" style={{ color: "inherit", textDecoration: "underline" }}>Бэкап</Link>.
      </span>
      <button
        type="button"
        onClick={() => setDismissedKey(interruptedKey)}
        aria-label="Скрыть уведомление о прерванной переиндексации"
        title="Скрыть"
        style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", display: "inline-flex", padding: 2 }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
