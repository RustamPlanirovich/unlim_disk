'use client';

import { useState } from 'react';
import { Loader2, RotateCcw, AlertCircle } from 'lucide-react';
import styles from '@/app/backup/page.module.css';

interface RecoveryWizardProps {
  step: 1 | 2 | 3;
  message: string;
  error: string;
  rebuilding: boolean;
  onRebuild: (full?: boolean) => void;
  onResetStep: () => void;
}

export default function RecoveryWizard({ step, message, error, rebuilding, onRebuild, onResetStep }: RecoveryWizardProps) {
  const [fullRebuild, setFullRebuild] = useState(false);

  return (
    <section className={styles['section']}>
      <div className={styles['sectionHeader']}>
        <h2>Мастер восстановления</h2>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className={styles['btnSecondary']} onClick={onResetStep}>Шаг {step} из 3</button>
            <button className={styles['addBtn']} onClick={() => onRebuild(fullRebuild)} disabled={rebuilding}>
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
