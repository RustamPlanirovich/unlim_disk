'use client';

import { CheckCircle2, XCircle, Loader2, Minimize2, X, Download, Pause, Play } from 'lucide-react';
import { useDownload } from '@/contexts/DownloadContext';
import styles from '@/app/page.module.css';

function formatSize(bytes: number) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatSpeed(bytesPerSecond: number) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  return `${formatSize(bytesPerSecond)}/s`;
}

export default function DownloadPanelOverlay() {
  const {
    downloads, panelHidden, panelMinimized,
    setPanelMinimized, dismissDownload, closePanel,
    pauseDownload, resumeDownload, cancelDownload,
  } = useDownload();

  if (panelHidden || downloads.length === 0) return null;

  const hasActive = downloads.some(d =>
    d.status === 'queued' ||
    d.status === 'preparing' ||
    d.status === 'downloading' ||
    d.status === 'assembling' ||
    d.status === 'paused'
  );
  const doneCount = downloads.filter(d => d.status === 'done').length;
  const errorCount = downloads.filter(d => d.status === 'error' || d.status === 'cancelled').length;

  if (panelMinimized) {
    return (
      <button
        className={styles['uploadIndicator']}
        style={{ bottom: '80px' }}
        onClick={() => setPanelMinimized(false)}
        title="Показать скачивания"
      >
        {hasActive ? (
          <Loader2 size={18} className={styles['uploadIndicatorSpin']} />
        ) : errorCount > 0 ? (
          <XCircle size={18} />
        ) : (
          <CheckCircle2 size={18} />
        )}
        <span className={styles['uploadIndicatorText']}>{doneCount}/{downloads.length}</span>
      </button>
    );
  }

  return (
    <div className={styles['uploadPanel']} style={{ bottom: '80px' }} role="dialog" aria-label="Скачивания">
      <div className={styles['uploadPanelHeader']}>
        <div className={styles['uploadPanelTitle']}>
          {hasActive ? (
            <Loader2 size={18} className={styles['uploadIndicatorSpin']} />
          ) : errorCount > 0 ? (
            <XCircle size={18} />
          ) : (
            <Download size={18} />
          )}
          <span>
            {hasActive
              ? `Скачивание: ${doneCount}/${downloads.length}`
              : errorCount > 0
                ? `Скачивание остановлено · ${errorCount} из ${downloads.length}`
                : `Скачивание завершено · ${doneCount} из ${downloads.length}`}
          </span>
        </div>
        <div className={styles['uploadPanelControls']}>
          <button
            className={styles['uploadPanelIconBtn']}
            onClick={() => setPanelMinimized(true)}
            title="Свернуть"
          >
            <Minimize2 size={16} />
          </button>
          <button
            className={styles['uploadPanelIconBtn']}
            onClick={closePanel}
            disabled={hasActive}
            title={hasActive ? 'Дождитесь завершения' : 'Закрыть'}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className={styles['uploadPanelList']}>
        {downloads.map(task => {
          const pct = task.totalSize > 0
            ? Math.round((task.downloadedBytes / task.totalSize) * 100)
            : task.status === 'done' ? 100 : 0;

          const isActive = task.status === 'queued' ||
            task.status === 'preparing' ||
            task.status === 'downloading' ||
            task.status === 'assembling';
          const isPaused = task.status === 'paused';
          const isFinished = task.status === 'done' || task.status === 'error' || task.status === 'cancelled';
          const canPause = task.status === 'preparing' || task.status === 'downloading';
          const speed = formatSpeed(task.speedBps);

          return (
            <div
              key={task.id}
              className={styles['uploadPanelItem']}
              data-status={
                task.status === 'done' ? 'completed' :
                task.status === 'error' || task.status === 'cancelled' ? 'failed' :
                'uploading'
              }
            >
              <div className={styles['uploadPanelItemIcon']}>
                {isActive && <Loader2 size={16} className={styles['uploadIndicatorSpin']} />}
                {isPaused && <Pause size={16} />}
                {task.status === 'done' && <CheckCircle2 size={16} />}
                {(task.status === 'error' || task.status === 'cancelled') && <XCircle size={16} />}
              </div>

              <div className={styles['uploadPanelItemInfo']}>
                <div className={styles['uploadPanelItemName']}>{task.filename}</div>
                <div className={styles['uploadPanelItemMeta']}>
                  {task.totalSize > 0 && (
                    <>{formatSize(task.downloadedBytes)} / {formatSize(task.totalSize)}</>
                  )}
                  {speed && task.status === 'downloading' && (
                    <> · {speed}</>
                  )}
                  {task.error && (
                    <span className={styles['uploadPanelItemError']}> · {task.error}</span>
                  )}
                  {task.status === 'done' && task.destinationPath && (
                    <> · {task.destinationPath}</>
                  )}
                </div>

                {(isActive || isPaused) && (
                  <div className={styles['uploadPanelItemStageRow']}>
                    {task.totalChunks > 1 && (
                      <span className={styles['uploadPanelStageBadge']}>
                        Чанк {Math.max(task.currentChunk, 1)} / {task.totalChunks}
                      </span>
                    )}
                    <span className={styles['uploadPanelStageText']}>
                      {isPaused ? 'Пауза' : task.phaseLabel || (task.status === 'assembling' ? 'Сохранение...' : `${pct}%`)}
                    </span>
                  </div>
                )}

                {(isActive || isPaused) && task.totalSize > 0 && (
                  <div className={styles['uploadPanelItemBar']}>
                    <div className={styles['uploadPanelItemBarFill']} style={{ width: `${pct}%` }} />
                  </div>
                )}

                {/* Controls */}
                <div style={{ display: 'flex', gap: '4px', marginTop: '4px' }}>
                  {canPause && (
                    <button
                      className={styles['uploadPanelFooterBtn']}
                      style={{ padding: '2px 8px', fontSize: '11px' }}
                      onClick={() => pauseDownload(task.id)}
                      title="Пауза"
                    >
                      <Pause size={11} style={{ display: 'inline', marginRight: '3px' }} />
                      Пауза
                    </button>
                  )}
                  {isPaused && (
                    <button
                      className={styles['uploadPanelFooterBtn']}
                      style={{ padding: '2px 8px', fontSize: '11px' }}
                      onClick={() => resumeDownload(task.id)}
                      title="Продолжить"
                    >
                      <Play size={11} style={{ display: 'inline', marginRight: '3px' }} />
                      Продолжить
                    </button>
                  )}
                  {(isActive || isPaused) && (
                    <button
                      className={styles['uploadPanelFooterBtn']}
                      style={{ padding: '2px 8px', fontSize: '11px' }}
                      onClick={() => cancelDownload(task.id)}
                      title="Отменить"
                    >
                      <X size={11} style={{ display: 'inline', marginRight: '3px' }} />
                      Отмена
                    </button>
                  )}
                  {isFinished && (
                    <button
                      className={styles['uploadPanelFooterBtn']}
                      style={{ padding: '2px 8px', fontSize: '11px' }}
                      onClick={() => dismissDownload(task.id)}
                    >
                      Убрать
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
