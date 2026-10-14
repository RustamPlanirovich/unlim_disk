import crypto from 'crypto';
import { createLogger } from '../logger';
import { getStateDb } from '../state/db';
import { processSingleton } from '@/lib/core/processSingleton';

const logger = createLogger('UploadQueue');

export type UploadStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'paused' | 'deferred';

export interface QueueItem {
  id: string;
  filename: string;
  path: string;
  size: number;
  mimeType: string;
  priority: number;
  status: UploadStatus;
  retryCount: number;
  errorMessage?: string;
  chunkIndex?: number;
  totalChunks?: number;
  uploadId?: string;
  batchId?: string;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
}

export interface QueueStats {
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  total: number;
}

const MAX_RETRIES = 3;

type QueueRow = {
  id: string;
  filename: string;
  path: string;
  size: number;
  mime_type: string;
  priority: number;
  status: UploadStatus;
  retry_count: number;
  error_message: string | null;
  chunk_index: number | null;
  total_chunks: number | null;
  upload_id: string | null;
  batch_id: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
};

function mapQueueRow(row: QueueRow): QueueItem {
  const item: QueueItem = {
    id: row.id,
    filename: row.filename,
    path: row.path,
    size: row.size,
    mimeType: row.mime_type,
    priority: row.priority,
    status: row.status,
    retryCount: row.retry_count,
    createdAt: row.created_at,
  };

  if (row.error_message !== null) item.errorMessage = row.error_message;
  if (row.chunk_index !== null) item.chunkIndex = row.chunk_index;
  if (row.total_chunks !== null) item.totalChunks = row.total_chunks;
  if (row.upload_id !== null) item.uploadId = row.upload_id;
  if (row.batch_id !== null) item.batchId = row.batch_id;
  if (row.started_at !== null) item.startedAt = row.started_at;
  if (row.completed_at !== null) item.completedAt = row.completed_at;

  return item;
}

class UploadQueue {
  private readonly database = getStateDb();

  addToQueue(files: Array<{
    filename: string;
    path: string;
    size: number;
    mimeType: string;
    priority?: number;
    chunkIndex?: number;
    totalChunks?: number;
    uploadId?: string;
  }>, batchId?: string): string[] {
    const generatedBatchId = batchId || crypto.randomUUID();
    const ids: string[] = [];
    const insertStatement = this.database.prepare(`
      INSERT INTO upload_queue (
        id, filename, path, size, mime_type, priority, status, retry_count, error_message,
        chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at, updated_at
      ) VALUES (
        @id, @filename, @path, @size, @mimeType, @priority, @status, @retryCount, @errorMessage,
        @chunkIndex, @totalChunks, @uploadId, @batchId, @createdAt, @startedAt, @completedAt, @updatedAt
      )
    `);

    const transaction = this.database.transaction((nextFiles: typeof files) => {
      for (const file of nextFiles) {
        const now = Date.now();
        const item: QueueItem = {
          id: crypto.randomUUID(),
          filename: file.filename,
          path: file.path,
          size: file.size,
          mimeType: file.mimeType,
          priority: file.priority || 0,
          status: 'pending',
          retryCount: 0,
          batchId: generatedBatchId,
          createdAt: now,
        };
        if (file.chunkIndex !== undefined) item.chunkIndex = file.chunkIndex;
        if (file.totalChunks !== undefined) item.totalChunks = file.totalChunks;
        if (file.uploadId !== undefined) item.uploadId = file.uploadId;
        insertStatement.run({
          ...item,
          errorMessage: null,
          startedAt: null,
          completedAt: null,
          updatedAt: now,
        });
        ids.push(item.id);
      }
    });

    transaction(files);
    logger.info(`Added ${files.length} files to queue`, { batchId: generatedBatchId });
    return ids;
  }

  getNextPending(): QueueItem | null {
    const transaction = this.database.transaction(() => {
      const row = this.database.prepare(`
        SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
               chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
        FROM upload_queue
        WHERE status = 'pending'
        ORDER BY priority DESC, created_at ASC
        LIMIT 1
      `).get() as QueueRow | undefined;

      if (!row) return null;

      const now = Date.now();
      this.database.prepare(`
        UPDATE upload_queue
        SET status = 'processing', started_at = ?, updated_at = ?, error_message = NULL
        WHERE id = ? AND status = 'pending'
      `).run(now, now, row.id);

      const claimedRow = this.database.prepare(`
        SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
               chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
        FROM upload_queue
        WHERE id = ?
      `).get(row.id) as QueueRow;

      if (claimedRow.status !== 'processing') return null;
      return mapQueueRow(claimedRow);
    });

    return transaction();
  }

  /**
   * `countAttempt`: this status change ends a failed attempt. A retry goes back
   * to `pending`, which used to leave the counter alone — only `failed` bumped
   * it — so `retryCount < MAX_RETRIES` stayed true and a permanent failure was
   * retried every half second, forever.
   */
  updateStatus(id: string, status: UploadStatus, errorMessage?: string, options: { countAttempt?: boolean } = {}): void {
    const current = this.getItem(id);
    if (!current) {
      logger.warn(`Item ${id} not found`);
      return;
    }

    const now = Date.now();
    const nextRetryCount = status === 'failed' || options.countAttempt === true
      ? current.retryCount + 1
      : current.retryCount;
    const nextStartedAt = status === 'processing'
      ? (current.startedAt ?? now)
      : current.startedAt ?? null;
    const nextCompletedAt = status === 'completed'
      ? now
      : (status === 'pending' || status === 'processing' || status === 'paused' || status === 'deferred'
        ? null
        : current.completedAt ?? null);

    this.database.prepare(`
      UPDATE upload_queue
      SET status = ?,
          retry_count = ?,
          error_message = ?,
          started_at = ?,
          completed_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      status,
      nextRetryCount,
      errorMessage ?? null,
      nextStartedAt,
      nextCompletedAt,
      now,
      id,
    );
  }

  getItem(id: string): QueueItem | null {
    const row = this.database.prepare(`
      SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
             chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
      FROM upload_queue
      WHERE id = ?
    `).get(id) as QueueRow | undefined;

    return row ? mapQueueRow(row) : null;
  }

  getStats(): QueueStats {
    const row = this.database.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
      FROM upload_queue
    `).get() as {
      total: number;
      pending: number | null;
      processing: number | null;
      completed: number | null;
      failed: number | null;
    };

    return {
      total: row.total,
      pending: row.pending ?? 0,
      processing: row.processing ?? 0,
      completed: row.completed ?? 0,
      failed: row.failed ?? 0,
    };
  }

  getByBatchId(batchId: string): QueueItem[] {
    const rows = this.database.prepare(`
      SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
             chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
      FROM upload_queue
      WHERE batch_id = ?
      ORDER BY created_at ASC
    `).all(batchId) as QueueRow[];

    return rows.map(mapQueueRow);
  }

  retryFailed(): number {
    const result = this.database.prepare(`
      UPDATE upload_queue
      SET status = 'pending', error_message = NULL, started_at = NULL, completed_at = NULL, updated_at = ?
      WHERE status = 'failed' AND retry_count < ?
    `).run(Date.now(), MAX_RETRIES);

    if (result.changes > 0) {
      logger.info(`Retrying ${result.changes} failed items`);
    }

    return result.changes;
  }

  pauseBatch(batchId?: string): number {
    const now = Date.now();
    const result = batchId
      ? this.database.prepare(`
          UPDATE upload_queue
          SET status = 'paused', updated_at = ?
          WHERE batch_id = ? AND status = 'pending'
        `).run(now, batchId)
      : this.database.prepare(`
          UPDATE upload_queue
          SET status = 'paused', updated_at = ?
          WHERE status = 'pending'
        `).run(now);

    if (result.changes > 0) {
      logger.info(`Paused ${result.changes} items`);
    }

    return result.changes;
  }

  resumeBatch(batchId?: string): number {
    const now = Date.now();
    const result = batchId
      ? this.database.prepare(`
          UPDATE upload_queue
          SET status = 'pending', error_message = NULL, completed_at = NULL, updated_at = ?
          WHERE batch_id = ? AND status IN ('paused', 'deferred')
        `).run(now, batchId)
      : this.database.prepare(`
          UPDATE upload_queue
          SET status = 'pending', error_message = NULL, completed_at = NULL, updated_at = ?
          WHERE status IN ('paused', 'deferred')
        `).run(now);

    if (result.changes > 0) {
      logger.info(`Resumed ${result.changes} items`);
    }

    return result.changes;
  }

  deferPending(batchId?: string): number {
    const now = Date.now();
    const result = batchId
      ? this.database.prepare(`
          UPDATE upload_queue
          SET status = 'deferred', updated_at = ?
          WHERE batch_id = ? AND status = 'pending'
        `).run(now, batchId)
      : this.database.prepare(`
          UPDATE upload_queue
          SET status = 'deferred', updated_at = ?
          WHERE status = 'pending'
        `).run(now);

    if (result.changes > 0) {
      logger.info(`Deferred ${result.changes} items`);
    }

    return result.changes;
  }

  clearCompleted(olderThanMs: number = 24 * 60 * 60 * 1000): number {
    const cutoff = Date.now() - olderThanMs;
    const result = this.database.prepare(`
      DELETE FROM upload_queue
      WHERE status = 'completed' AND completed_at IS NOT NULL AND completed_at < ?
    `).run(cutoff);

    if (result.changes > 0) {
      logger.info(`Cleared ${result.changes} completed items`);
    }

    return result.changes;
  }

  removeItem(id: string): boolean {
    const result = this.database.prepare('DELETE FROM upload_queue WHERE id = ?').run(id);
    return result.changes > 0;
  }

  removeByUploadId(uploadId: string): number {
    const result = this.database.prepare('DELETE FROM upload_queue WHERE upload_id = ?').run(uploadId);
    return result.changes;
  }

  clearAll(): void {
    this.database.prepare('DELETE FROM upload_queue').run();
    logger.info('Cleared all items');
  }

  getAllItems(): QueueItem[] {
    const rows = this.database.prepare(`
      SELECT id, filename, path, size, mime_type, priority, status, retry_count, error_message,
             chunk_index, total_chunks, upload_id, batch_id, created_at, started_at, completed_at
      FROM upload_queue
      ORDER BY created_at ASC
    `).all() as QueueRow[];

    return rows.map(mapQueueRow);
  }
}

export function getUploadQueue(): UploadQueue {
  return processSingleton('uploadQueue', () => new UploadQueue());
}
