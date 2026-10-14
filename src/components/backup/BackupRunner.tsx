'use client';

import { Loader2, Play, Pause, RotateCcw, AlertCircle, CheckCircle2, XCircle, Trash2 } from 'lucide-react';
import type { GroupConfig } from '@/lib/groups/types';
import { backupProgress, type BackupState } from '@/hooks/useBackupRunner';
import styles from '@/app/backup/page.module.css';

interface BackupRunnerProps {
  groups: GroupConfig[];
  backupState: BackupState;
  sourceId: string;
  setSourceId: (v: string) => void;
  targetIds: string[];
  starting: boolean;
  pausing: boolean;
  error: string;
  isResumable: boolean;
  canStart: boolean;
  progress: number;
  rateLimitWaitSec: number;
  onToggleTarget: (id: string) => void;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  roleLabel: (role: GroupConfig['role']) => string;
  roleBadgeClass: (role: GroupConfig['role']) => string;
  groupName: (id: string) => string;
}

const TARGET_STATUS_LABELS: Record<string, string> = {
  pending: 'ожидает',
  running: 'идёт',
  completed: 'готово',
  failed: 'ошибка',
};

export default function BackupRunner({
  groups, backupState, sourceId, setSourceId, targetIds,
  starting, pausing, error, isResumable, canStart, progress, rateLimitWaitSec,
  onToggleTarget, onStart, onPause, onReset, roleLabel, roleBadgeClass, groupName,
}: BackupRunnerProps) {
  const { processedFiles, targetCount } = backupProgress(backupState);
  return (
    <section className={styles['section']}>
      <h2 className={styles['sectionTitle']}>Запуск резервного копирования</h2>
      <p className={styles['sectionHint']}>
        Выберите исходную группу (откуда копировать) и одну или несколько целевых групп (куда копировать).
        Бот перебирает все файлы из источника и пересылает те, которых ещё нет в цели.
        Уже скопированные файлы пропускаются — повторный запуск безопасен.
        Если копирование прервалось, кнопка «Продолжить» возобновит его: список недостающих файлов пересчитывается заново, уже скопированное повторно не копируется.
        При превышении лимита запросов Telegram бот автоматически делает паузу и показывает обратный отсчёт.
      </p>
      <div className={styles['backupForm']}>
        <div className={styles['formRow']}>
          <label>Исходная группа</label>
          <select className={styles['select']} value={sourceId} onChange={e => setSourceId(e.target.value)}>
            <option value="">— выберите —</option>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name} ({roleLabel(g.role)})</option>)}
          </select>
        </div>
        <div className={styles['formRow']}>
          <label>Целевые группы (выберите одну или несколько)</label>
          <div className={styles['checkboxGroup']}>
            {groups.filter(g => g.id !== sourceId).map(g => (
              <label key={g.id} className={styles['checkboxLabel']}>
                <input
                  type="checkbox"
                  checked={targetIds.includes(g.id)}
                  onChange={() => onToggleTarget(g.id)}
                  disabled={backupState.status === 'running'}
                />
                <span>{g.name}</span>
                <span className={`${styles['badge']} ${roleBadgeClass(g.role)}`}>{roleLabel(g.role)}</span>
              </label>
            ))}
            {groups.filter(g => g.id !== sourceId).length === 0 && (
              <span className={styles['empty']}>Добавьте ещё группы выше</span>
            )}
          </div>
        </div>

        <div className={styles['backupActions']}>
          {backupState.status === 'running' ? (
            <button className={styles['btnWarning']} onClick={onPause} disabled={pausing}>
              {pausing ? <Loader2 size={16} className={styles['spin']} /> : <Pause size={16} />} Пауза
            </button>
          ) : isResumable ? (
            <button className={styles['btnPrimary']} onClick={onStart} disabled={!canStart || starting}>
              {starting ? <Loader2 size={16} className={styles['spin']} /> : <RotateCcw size={16} />} Продолжить
            </button>
          ) : (
            <button className={styles['btnPrimary']} onClick={onStart} disabled={!canStart}>
              {starting ? <Loader2 size={16} className={styles['spin']} /> : <Play size={16} />} Запустить резервное копирование
            </button>
          )}
          {(backupState.status === 'failed' || backupState.status === 'completed' || backupState.status === 'interrupted') && (
            <button className={styles['btnSecondary']} onClick={onReset} title="Сбросить статус">
              <Trash2 size={16} /> Сбросить
            </button>
          )}
        </div>
      </div>

      {error && <div className={styles['errorBox']}><AlertCircle size={16} /> {error}</div>}

      {backupState.errors && backupState.errors.length > 0 && (
        <div className={styles['errorList']}>
          {backupState.errors.map((e, i) => (
            <div key={i} className={styles['errorItem']}>
              <AlertCircle size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4 }} />
              {e}
            </div>
          ))}
        </div>
      )}

      {backupState.status !== 'idle' && (
        <div className={styles['progressBox']}>
          <div className={styles['progressHeader']}>
            {backupState.status === 'running' && <><Loader2 size={16} className={styles['spin']} /> Резервное копирование выполняется</>}
            {backupState.status === 'paused' && <><Pause size={16} /> Приостановлено — обработано {processedFiles} из {backupState.total}</>}
            {backupState.status === 'interrupted' && <><AlertCircle size={16} className={styles['iconError']} /> Прервано — нажмите «Продолжить»</>}
            {backupState.status === 'completed' && <><CheckCircle2 size={16} className={styles['iconSuccess']} /> Резервное копирование завершено</>}
            {backupState.status === 'failed' && <><XCircle size={16} className={styles['iconError']} /> Резервное копирование не удалось</>}
          </div>

          {rateLimitWaitSec > 0 && (
            <div className={styles['rateLimitBanner']}>
              <Loader2 size={14} className={styles['spin']} /> Ограничение запросов — ожидание {rateLimitWaitSec}с...
            </div>
          )}

          <div className={styles['progressBarBg']}>
            <div className={styles['progressBarFill']} style={{ width: `${progress}%` }} />
          </div>
          <div className={styles['progressStats']}>
            <span>
              Всего: {backupState.total}
              {targetCount > 1 && ` (на каждую из ${targetCount} целевых групп)`}
            </span>
            <span className={styles['statCopied']}>Скопировано: {backupState.copied}</span>
            <span className={styles['statSkipped']}>Пропущено: {backupState.skipped}</span>
            {backupState.failed > 0 && <span className={styles['statFailed']}>Ошибок: {backupState.failed}</span>}
            <span>{progress}%</span>
          </div>

          {backupState.currentFile && backupState.status === 'running' && (
            <div className={styles['currentFile']}>
              <Loader2 size={14} className={styles['spin']} /> {backupState.currentFile}
            </div>
          )}

          {backupState.targets && backupState.targets.length > 1 && (
            <div className={styles['targetList']}>
              {backupState.targets.map(t => (
                <div key={t.groupId} className={styles['targetRow']}>
                  <span className={styles['targetName']}>{groupName(t.groupId)}</span>
                  <span className={styles['statCopied']}>+{t.copied}</span>
                  <span className={styles['statSkipped']}>~{t.skipped}</span>
                  {t.failed > 0 && <span className={styles['statFailed']}>✗{t.failed}</span>}
                  <span className={`${styles['badge']} ${t.status === 'completed' ? styles['badgeActive'] : t.status === 'running' ? styles['badgeBackup'] : styles['badgeSecondary']}`}>
                    {TARGET_STATUS_LABELS[t.status] ?? t.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
