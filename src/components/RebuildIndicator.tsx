"use client";

import { useRebuild } from "@/contexts/RebuildContext";
import { RefreshCw } from "lucide-react";

export default function RebuildIndicator() {
  const { rebuilding, status } = useRebuild();

  if (!rebuilding) return null;

  const elapsed = status.startedAt
    ? Math.floor((Date.now() - status.startedAt) / 1000)
    : 0;

  const minutes = Math.floor(elapsed / 60);
  const seconds = elapsed % 60;
  const elapsedStr = minutes > 0 ? `${minutes}м ${seconds}с` : `${seconds}с`;

  return (
    <div style={{
      position: "fixed",
      top: 0,
      left: 0,
      right: 0,
      zIndex: 999,
      background: "color-mix(in srgb, var(--md-sys-color-tertiary-container) 85%, transparent)",
      borderBottom: "1px solid color-mix(in srgb, var(--md-sys-color-tertiary) 30%, transparent)",
      color: "var(--md-sys-color-on-tertiary-container)",
      padding: "6px 16px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      fontSize: "0.85rem",
      fontWeight: 500,
    }}>
      <RefreshCw
        size={14}
        style={{ animation: "spin 1.2s linear infinite" }}
      />
      <span>Переиндексация диска... {elapsedStr}</span>
    </div>
  );
}