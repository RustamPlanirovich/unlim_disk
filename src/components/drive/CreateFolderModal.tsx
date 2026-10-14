'use client';

import { useEffect, useRef, useState } from 'react';
import { FolderPlus } from 'lucide-react';
import styles from '@/app/page.module.css';
import ModalOverlay from '@/components/common/ModalOverlay';

interface CreateFolderModalProps {
  onConfirm: (input: string) => void;
  onClose: () => void;
}

export default function CreateFolderModal({ onConfirm, onClose }: CreateFolderModalProps) {
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleSubmit();
    if (e.key === 'Escape') onClose();
  };

  const hasComma = name.includes(',');
  const hasSlash = name.includes('/');

  return (
    <ModalOverlay className={styles['uploadOverlay']} onClose={onClose}>
      <div className={styles['metadataModal']} role="dialog" aria-modal="true" style={{ textAlign: 'left' }}>
        <div style={{ borderBottom: '1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 20%, transparent)', paddingBottom: '16px', marginBottom: '4px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <FolderPlus size={22} style={{ color: 'var(--md-sys-color-primary)', flexShrink: 0 }} />
            <h2 style={{ fontSize: '1.25rem', fontWeight: 600, margin: 0 }}>Новая папка</h2>
          </div>
        </div>

        <div>
          <label style={{ display: 'block', marginBottom: '8px', color: 'var(--md-sys-color-on-surface-variant)', fontSize: '0.875rem', fontWeight: 500 }}>
            Название
          </label>
          <input
            ref={inputRef}
            className={styles['inputField']}
            type="text"
            value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="папка1, папка2 или родитель/папка1, папка2"
          />
          <div style={{ marginTop: '10px', fontSize: '0.8rem', color: 'var(--md-sys-color-on-surface-variant)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <span>• Несколько папок: <code style={{ opacity: 0.8 }}>папка1, папка2, папка3</code></span>
            <span>• Вложенные папки: <code style={{ opacity: 0.8 }}>родитель/папка1, папка2</code></span>
          </div>
          {(hasComma || hasSlash) && name.trim() && (
            <Preview input={name} />
          )}
        </div>

        <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '8px', paddingTop: '16px', borderTop: '1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 20%, transparent)' }}>
          <button className={styles['modalBtnSecondary']} onClick={onClose}>
            Отмена
          </button>
          <button
            className={styles['modalBtn']}
            onClick={handleSubmit}
            disabled={!name.trim()}
            style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
          >
            <FolderPlus size={16} />
            Создать
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

function Preview({ input }: { input: string }) {
  const folders = parseFolderInput(input);
  if (folders.length === 0) return null;

  // group by parent for display
  const grouped = new Map<string, string[]>();
  for (const { parent, name } of folders) {
    const key = parent ?? '';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(name);
  }

  return (
    <div style={{ marginTop: '12px', padding: '12px', borderRadius: '10px', background: 'color-mix(in srgb, var(--md-sys-color-surface-variant) 15%, transparent)', fontSize: '0.8rem', color: 'var(--md-sys-color-on-surface-variant)' }}>
      <div style={{ fontWeight: 600, marginBottom: '6px' }}>Будет создано:</div>
      {Array.from(grouped.entries()).map(([parent, names]) => (
        <div key={parent || '__root__'} style={{ marginBottom: '4px' }}>
          {parent && <span style={{ opacity: 0.7 }}>📁 {parent} / </span>}
          {names.map((n, i) => (
            <span key={i}>
              {i > 0 && <span style={{ opacity: 0.5 }}>, </span>}
              <span>📁 {n}</span>
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

export function parseFolderInput(input: string): { name: string; parent: string | null }[] {
  const tokens = input.split(',').map(t => t.trim()).filter(Boolean);
  if (tokens.length === 0) return [];

  // Check if first token has a slash → extract parent
  const firstToken = tokens[0] ?? '';
  const firstSlash = firstToken.indexOf('/');
  if (firstSlash !== -1) {
    const parent = firstToken.slice(0, firstSlash).trim();
    const firstChild = firstToken.slice(firstSlash + 1).trim();
    const result: { name: string; parent: string | null }[] = [];
    if (parent) result.push({ name: parent, parent: null });
    if (firstChild) result.push({ name: firstChild, parent: parent || null });
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t) result.push({ name: t, parent: parent || null });
    }
    return result;
  }

  return tokens.map(name => ({ name, parent: null }));
}
