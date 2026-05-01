'use client';

import { useState, useRef, useCallback } from 'react';
import type { DriveItem } from '@/lib/drive/types';

export function useFileSelection(items: DriveItem[]) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const longPressTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastSelectedIdRef = useRef<number | null>(null);

  const toggleSelection = useCallback((id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) setSelectionMode(false);
      return next;
    });
  }, []);

  const handleItemClick = useCallback((id: number, e: React.MouseEvent) => {
    const isMeta = e.metaKey || e.ctrlKey;
    const isShift = e.shiftKey;

    if (isMeta) {
      e.stopPropagation();
      setSelectionMode(true);
      setSelectedIds(prev => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
          if (next.size === 0) setSelectionMode(false);
        } else {
          next.add(id);
        }
        return next;
      });
      lastSelectedIdRef.current = id;
      return true;
    }

    if (isShift) {
      e.stopPropagation();
      const lastId = lastSelectedIdRef.current;
      if (lastId === null) {
        setSelectionMode(true);
        setSelectedIds(new Set([id]));
        lastSelectedIdRef.current = id;
        return true;
      }
      const lastIdx = items.findIndex(item => item.id === lastId);
      const curIdx = items.findIndex(item => item.id === id);
      if (lastIdx === -1 || curIdx === -1) return true;
      const [from, to] = lastIdx < curIdx ? [lastIdx, curIdx] : [curIdx, lastIdx];
      const rangeIds = items.slice(from, to + 1).map(item => item.id);
      setSelectionMode(true);
      setSelectedIds(prev => new Set([...prev, ...rangeIds]));
      return true;
    }

    return false;
  }, [items]);

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(items.map(item => item.id)));
    setSelectionMode(true);
    lastSelectedIdRef.current = null;
  }, [items]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectionMode(false);
    lastSelectedIdRef.current = null;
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
    handleItemClick,
    selectAll,
    clearSelection,
    handleLongPressStart,
    handleLongPressCancel,
  };
}
