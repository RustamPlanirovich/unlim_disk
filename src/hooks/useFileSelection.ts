'use client';

import { useState, useRef, useCallback } from 'react';
import type { DriveItem } from '@/lib/drive/types';

export function useFileSelection(items: DriveItem[]) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const longPressTimerRef = useRef<NodeJS.Timeout | null>(null);

  const toggleSelection = useCallback((id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) setSelectionMode(false);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(items.map(item => item.id)));
    setSelectionMode(true);
  }, [items]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  }, []);

  const handleLongPressStart = useCallback((id: number) => {
    if (selectionMode) return;
    longPressTimerRef.current = setTimeout(() => {
      if (navigator.vibrate) navigator.vibrate(50);
      setSelectionMode(true);
      setSelectedIds(new Set([id]));
    }, 500);
  }, [selectionMode]);

  const handleLongPressCancel = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  return {
    selectedIds,
    selectionMode,
    toggleSelection,
    selectAll,
    clearSelection,
    handleLongPressStart,
    handleLongPressCancel,
  };
}
