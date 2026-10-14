'use client';

import { Loader2, RefreshCw, ChevronDown, ChevronUp, FileText } from 'lucide-react';
import styles from '@/app/backup/page.module.css';

interface LogEntry { ts: string; level: string; message: string; meta?: Record<string, unknown> }

interface LogViewerProps {
  entries: LogEntry[];
  loading: boolean;
  level: string;
  open: boolean;
  onToggle: () => void;
  onRefresh: () => void;
  onLevelChange: (level: string) => void;
}

export default function LogViewer({ entries, loading, level, open, onToggle, onRefresh, onLevelChange }: LogViewerProps) {
  return (
    <section className={styles['section']}>
      <div className={styles['sectionHeader']}>
        <h2><FileText size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />Логи загрузок</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            className={styles['selectInline']}
            value={level}
            onChange={e => onLevelChange(e.target.value)}
          >
            <option value="">Все уровни</option>
            <option value="error">Ошибка</option>
            <option value="warn">Предупреждение</option>
            <option value="info">Инфо</option>
          </select>
          <button className={styles['healthRefreshBtn']} onClick={onRefresh} disabled={loading} title="Обновить">
            {loading ? <Loader2 size={16} className={styles['spin']} /> : <RefreshCw size={16} />}
          </button>
          <button className={styles['addBtn']} onClick={onToggle}>
            {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />} {open ? 'Скрыть' : 'Показать'}
          </button>
        </div>
      </div>

      <p className={styles['sectionHint']}>
        Журнал операций загрузки файлов. Фильтруйте по уровню: <strong>Ошибка</strong> — сбои при пересылке,
        <strong> Предупреждение</strong> — нештатные ситуации (rate limit, пропуски),
        <strong> Инфо</strong> — обычный ход работы.
        Логи не обновляются автоматически — нажмите кнопку обновления или раскройте раздел заново.
      </p>

      {open && (
        <div className={styles['logList']}>
          {loading && <div className={styles['empty']}><Loader2 size={14} className={styles['spin']} /> Загрузка…</div>}
          {!loading && entries.length === 0 && <div className={styles['empty']}>Нет записей в логе.</div>}
          {!loading && entries.map((e, i) => (
            <div key={i} className={`${styles['logRow']} ${(styles as any)[`logLevel_${e.level}`] ?? ''}`}>
              <span className={styles['logTs']}>{new Date(e.ts).toLocaleString()}</span>
              <span className={`${styles['logBadge']} ${(styles as any)[`logBadge_${e.level}`] ?? ''}`}>{e.level}</span>
              <span className={styles['logMsg']}>{e.message}</span>
              {e.meta && <span className={styles['logMeta']}>{JSON.stringify(e.meta)}</span>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
