'use client';

import { useState, useCallback } from 'react';
import type { DriveItem } from '@/lib/drive/types';
import { getItemStreamUrl } from '@/lib/drive/types';

interface UseTextEditorOptions {
  currentPath: string;
  /** The disk being browsed: where a new note is created. */
  groupId: string;
  onSaved: () => Promise<void> | void;
  pushNotice: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export function useTextEditor({ currentPath, groupId, onSaved, pushNotice }: UseTextEditorOptions) {
  const [textEditorOpen, setTextEditorOpen] = useState(false);
  const [textEditorSaving, setTextEditorSaving] = useState(false);
  const [textEditorError, setTextEditorError] = useState<string | null>(null);
  const [savedTextFileId, setSavedTextFileId] = useState<number | null>(null);
  const [editingTextFile, setEditingTextFile] = useState<DriveItem | null>(null);
  const [textEditorLoading, setTextEditorLoading] = useState(false);
  const [textForm, setTextForm] = useState({ filename: '', content: '' });
  // What the form held when the note was opened or last saved, so closing can
  // tell whether anything would be lost.
  const [savedForm, setSavedForm] = useState({ filename: '', content: '' });

  const getNormalizedTextFilename = useCallback((filename: string) => {
    const trimmed = filename.trim();
    if (!trimmed) return '';
    return trimmed.toLowerCase().endsWith('.txt') ? trimmed : `${trimmed}.txt`;
  }, []);

  const resetTextEditor = useCallback(() => {
    setTextEditorOpen(false);
    setTextEditorSaving(false);
    setTextEditorLoading(false);
    setTextEditorError(null);
    setSavedTextFileId(null);
    setEditingTextFile(null);
    setTextForm({ filename: '', content: '' });
    setSavedForm({ filename: '', content: '' });
  }, []);

  const openTextEditor = useCallback(() => {
    setTextEditorError(null);
    setSavedTextFileId(null);
    setEditingTextFile(null);
    setTextForm({ filename: '', content: '' });
    setSavedForm({ filename: '', content: '' });
    setTextEditorOpen(true);
  }, []);

  const downloadTextDraft = useCallback(() => {
    const filename = getNormalizedTextFilename(textForm.filename) || 'untitled.txt';
    const blob = new Blob([textForm.content], { type: 'text/plain;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(objectUrl);
  }, [getNormalizedTextFilename, textForm.content, textForm.filename]);

  // A text link is a file share token like any other: the bare
  // `/api/share/text/<id>` it used to be served any message id to anyone.
  const createTextShareUrl = useCallback(async (id?: number | null): Promise<string | null> => {
    if (id === null || id === undefined || typeof window === 'undefined') return null;
    const res = await fetch('/api/share/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: id, groupId: editingTextFile?.groupId ?? groupId, ttl: '30d' }),
    });
    const data = await res.json().catch(() => ({})) as { token?: string; error?: string };
    if (!res.ok || data.token === undefined || data.token === '') {
      throw new Error(data.error ?? 'Не удалось создать ссылку');
    }
    return `${window.location.origin}/api/share/text/${id}?token=${encodeURIComponent(data.token)}`;
  }, [editingTextFile, groupId]);

  const shareTextFile = useCallback(async () => {
    if (!savedTextFileId) {
      setTextEditorError('Сначала сохраните файл, чтобы поделиться ссылкой.');
      return;
    }
    let shareUrl: string | null;
    try {
      shareUrl = await createTextShareUrl(savedTextFileId);
    } catch (error) {
      setTextEditorError(error instanceof Error ? error.message : 'Не удалось создать ссылку');
      return;
    }
    if (shareUrl === null) return;
    const title = getNormalizedTextFilename(textForm.filename) || 'untitled.txt';
    try {
      if (navigator.share) {
        await navigator.share({ title, text: textForm.content.slice(0, 2000) || title, url: shareUrl });
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      pushNotice('Публичная ссылка скопирована', 'success');
    } catch {
      prompt('Скопируйте публичную ссылку:', shareUrl);
    }
  }, [getNormalizedTextFilename, createTextShareUrl, savedTextFileId, textForm.content, textForm.filename, pushNotice]);

  const copyShareLink = useCallback(async () => {
    if (savedTextFileId === null) {
      setTextEditorError('Сначала сохраните файл, чтобы получить ссылку.');
      return;
    }
    let shareUrl: string | null;
    try {
      shareUrl = await createTextShareUrl(savedTextFileId);
    } catch (error) {
      setTextEditorError(error instanceof Error ? error.message : 'Не удалось создать ссылку');
      return;
    }
    if (shareUrl === null) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      pushNotice('Ссылка скопирована', 'success');
    } catch {
      prompt('Скопируйте ссылку:', shareUrl);
    }
  }, [createTextShareUrl, savedTextFileId, pushNotice]);

  const openTextFileEditor = useCallback(async (item: DriveItem) => {
    setTextEditorOpen(true);
    setTextEditorLoading(true);
    setTextEditorSaving(false);
    setTextEditorError(null);
    setSavedTextFileId(item.id);
    setEditingTextFile(item);
    try {
      // The note's own disk: read-text otherwise reads the default one, where
      // the same id is some other file.
      const diskParam = item.groupId ? `&groupId=${encodeURIComponent(item.groupId)}` : '';
      const response = await fetch(`/api/read-text?id=${item.id}${diskParam}`);
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Не удалось загрузить текстовый файл.');
      }
      const text = await response.text();
      const loaded = { filename: item.filename || 'untitled.txt', content: text };
      setTextForm(loaded);
      setSavedForm(loaded);
    } catch (error) {
      setTextEditorError(error instanceof Error ? error.message : 'Не удалось загрузить текстовый файл.');
    } finally {
      setTextEditorLoading(false);
    }
  }, []);

  const saveTextFile = useCallback(async () => {
    const normalizedFilename = getNormalizedTextFilename(textForm.filename);
    if (!normalizedFilename) {
      setTextEditorError('Введите имя файла.');
      return;
    }
    setTextEditorSaving(true);
    setTextEditorError(null);
    try {
      const response = await fetch(editingTextFile ? '/api/update-text' : '/api/create-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingTextFile?.id,
          // An existing note is saved on the disk it came from; a new one on
          // the disk being browsed.
          groupId: editingTextFile?.groupId ?? groupId,
          filename: normalizedFilename,
          path: editingTextFile?.path || currentPath,
          content: textForm.content,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Не удалось сохранить текстовый файл.');
      setSavedTextFileId(data.file?.id ?? null);
      setEditingTextFile(data.file ?? editingTextFile);
      setSavedForm(textForm);
      await onSaved();
      pushNotice('Файл сохранён', 'success');
    } catch (error) {
      setTextEditorError(error instanceof Error ? error.message : 'Не удалось сохранить текстовый файл.');
    } finally {
      setTextEditorSaving(false);
    }
  }, [currentPath, editingTextFile, getNormalizedTextFilename, groupId, textForm, onSaved, pushNotice]);

  const isDirty = textForm.content !== savedForm.content || textForm.filename !== savedForm.filename;

  return {
    isDirty,
    textEditorOpen,
    textEditorSaving,
    textEditorError,
    savedTextFileId,
    editingTextFile,
    textEditorLoading,
    textForm,
    setTextForm,
    setSavedTextFileId,
    setTextEditorError,
    resetTextEditor,
    openTextEditor,
    openTextFileEditor,
    saveTextFile,
    downloadTextDraft,
    shareTextFile,
    copyShareLink,
  };
}
