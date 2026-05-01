'use client';

import { CheckCircle2, XCircle, Clock, Loader2, Minimize2, X, Pause, Play, Square } from 'lucide-react';
import { useUpload } from '@/contexts/UploadContext';
import styles from '@/app/page.module.css';

function formatSize(bytes: number) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatSpeed(bps: number) {
  if (bps === 0) return '0 B/s';
  const k = 1024;
  const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const i = Math.floor(Math.log(bps) / Math.log(k));
  return parseFloat((bps / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatTime(seconds: number) {
  if (!isFinite(seconds) || seconds < 0) return 'calculating...';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return `${m}m ${s}s`;
}

function formatLastActivity(lastProgressAt?: number) {
  if (!lastProgressAt) return null;
  const elapsedSec = Math.max(0, Math.floor((Date.now() - lastProgressAt) / 1000));
  return `последняя активность ${elapsedSec}с назад`;
}

export default function UploadPanelOverlay() {
  const {
    uploadQueue,
    uploadPanelHidden,
    uploadPanelMinimized,
    uploadQueuePaused,
    setUploadPanelMinimized,
    cancelUpload,
    cancelAllUploads,
    pauseUploads,
    resumeUploads,
    closeUploadPanel,
    clearCompletedUploads,
  } = useUpload();

  const hasActiveUploads = uploadQueue.some(it => it.status === 'pending' || it.status === 'uploading');

  const uploadStats = {
    total: uploadQueue.length,
    pending: uploadQueue.filter(it => it.status === 'pending').length,
    uploading: uploadQueue.filter(it => it.status === 'uploading').length,
    completed: uploadQueue.filter(it => it.status === 'completed').length,
    failed: uploadQueue.filter(it => it.status === 'failed').length,
    canceled: uploadQueue.filter(it => it.status === 'canceled').length,
  };

  const overallProgressPercent = uploadQueue.length === 0
    ? 0
    : Math.round(
        uploadQueue.reduce((sum, it) => {
          if (it.status === 'completed' || it.status === 'failed' || it.status === 'canceled') return sum + 100;
          return sum + (it.progressPercent || 0);
        }, 0) / uploadQueue.length
      );

  const currentUploadingItem = uploadQueue.find(it => it.status === 'uploading');
  const currentLastActivity = formatLastActivity(currentUploadingItem?.lastProgressAt);

  if (uploadPanelHidden) return null;

  if (uploadPanelMinimized) {
    return (
      <button
        className={styles['uploadIndicator']}
        onClick={() => setUploadPanelMinimized(false)}
        title="Показать очередь загрузки"
      >
        {hasActiveUploads ? (
          uploadQueuePaused ? <Pause size={18} /> : <Loader2 size={18} className={styles['uploadIndicatorSpin']} />
        ) : uploadStats.failed > 0 ? (
          <XCircle size={18} />
        ) : (
          <CheckCircle2 size={18} />
        )}
        <span className={styles['uploadIndicatorText']}>
          {hasActiveUploads
            ? uploadQueuePaused ? 'Пауза' : `${uploadStats.completed + uploadStats.failed}/${uploadStats.total}`
            : `${uploadStats.total}`}
        </span>
        {hasActiveUploads && (
          <span className={styles['uploadIndicatorPct']}>{overallProgressPercent}%</span>
        )}
      </button>
    );
  }

  return (
    <div className={styles['uploadPanel']} role="dialog" aria-label="Очередь загрузки">
      <div className={styles['uploadPanelHeader']}>
        <div className={styles['uploadPanelTitle']}>
          {hasActiveUploads ? (
            uploadQueuePaused ? <Pause size={18} /> : <Loader2 size={18} className={styles['uploadIndicatorSpin']} />
          ) : uploadStats.failed > 0 ? (
            <XCircle size={18} />
          ) : (
            <CheckCircle2 size={18} />
          )}
          <span>
            {hasActiveUploads
              ? uploadQueuePaused
                ? `Загрузка на паузе · ${uploadStats.completed + uploadStats.failed}/${uploadStats.total}`
                : `Загрузка: ${uploadStats.completed + uploadStats.failed}/${uploadStats.total}`
              : `Загрузка завершена · ${uploadStats.completed} из ${uploadStats.total}`}
          </span>
        </div>
        <div className={styles['uploadPanelControls']}>
          {hasActiveUploads && (
            <button
              className={styles['uploadPanelIconBtn']}
              onClick={uploadQueuePaused ? resumeUploads : pauseUploads}
              title={uploadQueuePaused ? 'Продолжить всю загрузку' : 'Поставить всю загрузку на паузу'}
              aria-label={uploadQueuePaused ? 'Продолжить всю загрузку' : 'Поставить всю загрузку на паузу'}
            >
              {uploadQueuePaused ? <Play size={16} /> : <Pause size={16} />}
            </button>
          )}
          {hasActiveUploads && (
            <button
              className={styles['uploadPanelIconBtn']}
              onClick={() => { void cancelAllUploads(); }}
              title="Отменить всю загрузку"
              aria-label="Отменить всю загрузку"
            >
              <Square size={15} />
            </button>
          )}
          <button
            className={styles['uploadPanelIconBtn']}
            onClick={() => setUploadPanelMinimized(true)}
            title="Свернуть"
            aria-label="Свернуть окно загрузки"
          >
            <Minimize2 size={16} />
          </button>
          <button
            className={styles['uploadPanelIconBtn']}
            onClick={closeUploadPanel}
            disabled={hasActiveUploads}
            title={hasActiveUploads ? 'Дождитесь завершения загрузки' : 'Закрыть'}
            aria-label="Закрыть окно загрузки"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className={styles['uploadPanelSummary']}>
        <div className={styles['uploadPanelProgressBg']}>
          <div className={styles['uploadPanelProgressFill']} style={{ width: `${overallProgressPercent}%` }} />
        </div>
        <div className={styles['uploadPanelStatsRow']}>
          <span>Всего: {uploadStats.total}</span>
          <span>Ожидает: {uploadStats.pending}</span>
          <span>Загружается: {uploadStats.uploading}</span>
          <span>Готово: {uploadStats.completed}</span>
          {uploadStats.canceled > 0 && (
            <span>Отменено: {uploadStats.canceled}</span>
          )}
          {uploadStats.failed > 0 && (
            <span className={styles['uploadPanelFailed']}>Ошибок: {uploadStats.failed}</span>
          )}
        </div>
        {currentUploadingItem && (
          <div className={styles['uploadPanelCurrent']}>
            <span className={styles['uploadPanelCurrentName']}>{currentUploadingItem.file.name}</span>
            <span className={styles['uploadPanelCurrentMeta']}>
              {formatSize(currentUploadingItem.loadedBytes)} / {formatSize(currentUploadingItem.totalBytes)} · {formatSpeed(currentUploadingItem.speedBps)} · {formatTime(currentUploadingItem.timeRemainingSec)}
            </span>
            {(currentUploadingItem.phaseLabel || currentLastActivity || currentUploadingItem.totalChunks) && (
              <div className={styles['uploadPanelCurrentStageRow']}>
                {currentUploadingItem.totalChunks !== undefined && currentUploadingItem.chunkIndex !== undefined && (
                  <span className={styles['uploadPanelStageBadge']}>
                    Чанк {currentUploadingItem.chunkIndex + 1} / {currentUploadingItem.totalChunks}
                  </span>
                )}
                {currentUploadingItem.isResuming && (
                  <span className={styles['uploadPanelStageBadge']}>Продолжение</span>
                )}
                {currentUploadingItem.phaseLabel && (
                  <span className={styles['uploadPanelCurrentStageText']}>{currentUploadingItem.phaseLabel}</span>
                )}
                {currentLastActivity && (
                  <span className={styles['uploadPanelCurrentStageMeta']}>{currentLastActivity}</span>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className={styles['uploadPanelList']}>
        {uploadQueue.map(item => {
          const lastActivity = formatLastActivity(item.lastProgressAt);
          const isStageWarning = item.phase === 'retrying-chunk' || (item.status === 'uploading' && !!lastActivity && Date.now() - (item.lastProgressAt ?? 0) > 15000);
          const canCancel = item.status === 'pending' || item.status === 'uploading';

          return (
            <div key={item.id} className={styles['uploadPanelItem']} data-status={item.status}>
              <div className={styles['uploadPanelItemIcon']}>
                {item.status === 'pending' && <Clock size={16} />}
                {item.status === 'uploading' && <Loader2 size={16} className={styles['uploadIndicatorSpin']} />}
                {item.status === 'completed' && <CheckCircle2 size={16} />}
                {item.status === 'failed' && <XCircle size={16} />}
                {item.status === 'canceled' && <XCircle size={16} />}
              </div>
              <div className={styles['uploadPanelItemInfo']}>
                <div className={styles['uploadPanelItemName']}>{item.file.name}</div>
                <div className={styles['uploadPanelItemMeta']}>
                  {formatSize(item.file.size)} · {item.targetPath === '/' ? 'My Drive' : item.targetPath}
                  {item.error && <span className={styles['uploadPanelItemError']}> · {item.error}</span>}
                </div>
                {(item.phaseLabel || item.totalChunks !== undefined || item.isResuming || lastActivity) && (
                  <div className={styles['uploadPanelItemStageRow']}>
                    {item.totalChunks !== undefined && item.chunkIndex !== undefined && (
                      <span className={styles['uploadPanelStageBadge']}>
                        {item.chunkIndex + 1}/{item.totalChunks}
                      </span>
                    )}
                    {item.isResuming && (
                      <span className={styles['uploadPanelStageBadge']}>Продолжение</span>
                    )}
                    {item.phaseLabel && (
                      <span className={isStageWarning ? styles['uploadPanelStageWarning'] : styles['uploadPanelStageText']}>
                        {item.phaseLabel}
                      </span>
                    )}
                    {lastActivity && (
                      <span className={styles['uploadPanelStageMeta']}>{lastActivity}</span>
                    )}
                  </div>
                )}
                {item.status === 'uploading' && (
                  <div className={styles['uploadPanelItemBar']}>
                    <div className={styles['uploadPanelItemBarFill']} style={{ width: `${item.progressPercent}%` }} />
                  </div>
                )}
              </div>
              {canCancel && (
                <button
                  className={styles['uploadPanelItemActionBtn']}
                  onClick={() => cancelUpload(item.id)}
                  title="Отменить загрузку"
                  aria-label={`Отменить загрузку ${item.file.name}`}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {!hasActiveUploads && uploadStats.completed + uploadStats.failed + uploadStats.canceled > 0 && (
        <div className={styles['uploadPanelFooter']}>
          <button className={styles['uploadPanelFooterBtn']} onClick={clearCompletedUploads}>
            Очистить завершённые
          </button>
        </div>
      )}
    </div>
  );
}
