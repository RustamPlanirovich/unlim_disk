'use client';

import { useState } from 'react';
import { Loader2, RotateCcw, AlertCircle } from 'lucide-react';
import styles from '@/app/backup/page.module.css';
import type { GroupConfig } from '@/lib/groups/types';

interface RecoveryWizardProps {
  step: 1 | 2 | 3;
  message: string;
  error: string;
  rebuilding: boolean;
  groups: GroupConfig[];
  onRebuild: (full?: boolean, groupId?: string) => void;
  onResetStep: () => void;
}

export default function RecoveryWizard({ step, message, error, rebuilding, groups, onRebuild, onResetStep }: RecoveryWizardProps) {
  const [fullRebuild, setFullRebuild] = useState(false);
  const [groupId, setGroupId] = useState('');

  // The list arrives after the first render, so the active disk is resolved on
  // the fly rather than stored: an empty selection means "the active one", which
  // is what the button did before it could target anything else.
  const selectedGroupId = groupId || groups.find(group => group.role === 'active')?.id || '';

  return (
    <section className={styles['section']}>
      <div className={styles['sectionHeader']}>
        <h2>Мастер восстановления</h2>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className={styles['btnSecondary']} onClick={onResetStep}>Шаг {step} из 3</button>
            <select
              value={selectedGroupId}
              onChange={(e) => setGroupId(e.target.value)}
              disabled={rebuilding || groups.length === 0}
              title="Какой диск переиндексировать"
              style={{
                background: 'var(--neu-surface)',
                border: '1px solid var(--neu-border)',
                borderRadius: '6px',
                padding: '4px 8px',
                color: 'var(--md-sys-color-on-surface)',
                fontSize: '0.85rem',
              }}
            >
              {groups.map(group => (
                <option key={group.id} value={group.id}>{group.name}</option>
              ))}
            </select>
            <button
              className={styles['addBtn']}
              onClick={() => onRebuild(fullRebuild, selectedGroupId)}
              disabled={rebuilding || !selectedGroupId}
            >
              {rebuilding ? <Loader2 size={16} className={styles['spin']} /> : <RotateCcw size={16} />} Перестроить индекс
            </button>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', cursor: 'pointer', userSelect: 'none' }}>
            <input
              type="checkbox"
              checked={fullRebuild}
              onChange={(e) => setFullRebuild(e.target.checked)}
              disabled={rebuilding}
              style={{ cursor: 'pointer' }}
            />
            <span>С самого первого сообщения (полный индекс)</span>
          </label>
        </div>
      </div>

      <p className={styles['sectionHint']}>
        Используйте этот раздел, если индекс файлов повреждён или потерян (например, после переноса сервера).
        Шаги выполняются последовательно: сначала убедитесь, что группы настроены, затем запустите перестройку индекса — бот пройдёт по истории Telegram и восстановит SQLite-базу.
        Кнопка «Шаг N из 3» сбрасывает прогресс визарда обратно на шаг 1.
      </p>

      <div className={styles['recoveryWizard']}>
        {([
          { n: 1, title: 'Проверить группы', desc: 'Убедитесь, что активная исходная группа задана и есть хотя бы одна резервная цель.' },
          { n: 2, title: 'Перестроить индекс', desc: 'Сканировать историю Telegram и восстановить SQLite-индекс из сообщений.' },
          { n: 3, title: 'Проверить результат', desc: 'Убедитесь, что индекс снова доступен и статус резервного копирования в норме.' },
        ] as const).map(({ n, title, desc }) => (
          <div key={n} className={`${styles['recoveryStep']} ${step >= n ? styles['recoveryStepActive'] : ''}`}>
            <div className={styles['recoveryStepBadge']}>{n}</div>
            <div><h3>{title}</h3><p>{desc}</p></div>
          </div>
        ))}
      </div>

      {message && <div className={styles['recoveryInfo']}>{message}</div>}
      {error && <div className={styles['errorBox']}><AlertCircle size={16} /> {error}</div>}
    </section>
  );
}
