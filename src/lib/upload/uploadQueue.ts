import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createLogger } from '../logger';

const logger = createLogger('UploadQueue');

/**
 * Persistent upload queue with JSON storage
 * Supports atomic operations, priority ordering, and retry logic
 */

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

const DATA_DIR = path.join(process.cwd(), 'data');
const QUEUE_FILE = path.join(DATA_DIR, 'upload-queue.json');
const MAX_RETRIES = 3;

class UploadQueue {
  private queue: QueueItem[] = [];
  private lockFile: string;

  constructor() {
    this.lockFile = QUEUE_FILE + '.lock';
    this.loadQueue();
  }

  private loadQueue(): void {
    try {
      if (fs.existsSync(QUEUE_FILE)) {
        const data = fs.readFileSync(QUEUE_FILE, 'utf-8');
        this.queue = JSON.parse(data);

        // Reset any items stuck in 'processing' state (from previous crash)
        let resetCount = 0;
        this.queue.forEach(item => {
          if (item.status === 'processing') {
            item.status = 'pending';
            resetCount++;
          }
        });
        // Reset deferred items on startup (auto-resume after restart)
        this.queue.forEach(item => {
          if (item.status === 'deferred') {
            item.status = 'pending';
            resetCount++;
          }
        });

        if (resetCount > 0) {
          logger.info(`Reset ${resetCount} stuck items to pending`);
          this.saveQueue();
        }
      }
    } catch (err) {
      logger.error('Failed to load queue', { message: err instanceof Error ? err.message : String(err) });
      this.queue = [];
    }
  }

  private saveQueue(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }

      // Atomic write: temp file + rename
      const tempFile = QUEUE_FILE + '.tmp';
      fs.writeFileSync(tempFile, JSON.stringify(this.queue, null, 2), 'utf-8');
      fs.renameSync(tempFile, QUEUE_FILE);
    } catch (err) {
      logger.error('Failed to save queue', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * Add files to the queue
   */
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

    files.forEach(file => {
      const item: QueueItem = {
        id: crypto.randomUUID(),
        filename: file.filename,
        path: file.path,
        size: file.size,
        mimeType: file.mimeType,
        priority: file.priority || 0,
        status: 'pending',
        retryCount: 0,
        chunkIndex: file.chunkIndex,
        totalChunks: file.totalChunks,
        uploadId: file.uploadId,
        batchId: generatedBatchId,
        createdAt: Date.now(),
      };

      this.queue.push(item);
      ids.push(item.id);
    });

    this.saveQueue();
    logger.info(`Added ${files.length} files to queue`, { batchId: generatedBatchId });

    return ids;
  }

  /**
   * Get next pending item (sorted by priority desc, then createdAt asc)
   */
  getNextPending(): QueueItem | null {
    const pending = this.queue
      .filter(item => item.status === 'pending')
      .sort((a, b) => {
        if (a.priority !== b.priority) {
          return b.priority - a.priority; // Higher priority first
        }
        return a.createdAt - b.createdAt; // Older first
      });

    return pending[0] || null;
  }

  /**
   * Update item status
   */
  updateStatus(id: string, status: UploadStatus, errorMessage?: string): void {
    const item = this.queue.find(i => i.id === id);
    if (!item) {
      logger.warn(`Item ${id} not found`);
      return;
    }

    item.status = status;
    item.errorMessage = errorMessage;

    if (status === 'processing') {
      item.startedAt = Date.now();
    } else if (status === 'completed') {
      item.completedAt = Date.now();
    } else if (status === 'failed') {
      item.retryCount++;
    }

    this.saveQueue();
  }

  /**
   * Get item by ID
   */
  getItem(id: string): QueueItem | null {
    return this.queue.find(i => i.id === id) || null;
  }

  /**
   * Get queue statistics
   */
  getStats(): QueueStats {
    const stats: QueueStats = {
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
      total: this.queue.length,
    };

    this.queue.forEach(item => {
      if (item.status in stats) (stats as any)[item.status]++;
    });

    return stats;
  }

  /**
   * Get items by batch ID
   */
  getByBatchId(batchId: string): QueueItem[] {
    return this.queue.filter(item => item.batchId === batchId);
  }

  /**
   * Retry failed items (reset to pending if retryCount < MAX_RETRIES)
   */
  retryFailed(): number {
    let retried = 0;

    this.queue.forEach(item => {
      if (item.status === 'failed' && item.retryCount < MAX_RETRIES) {
        item.status = 'pending';
        item.errorMessage = undefined;
        retried++;
      }
    });

    if (retried > 0) {
      this.saveQueue();
      logger.info(`Retrying ${retried} failed items`);
    }

    return retried;
  }

  /**
   * Pause all pending/processing items in a batch (or all if no batchId)
   */
  pauseBatch(batchId?: string): number {
    let paused = 0;
    this.queue.forEach(item => {
      if (batchId && item.batchId !== batchId) return;
      if (item.status === 'pending') {
        item.status = 'paused';
        paused++;
      }
    });
    if (paused > 0) {
      this.saveQueue();
      logger.info(`Paused ${paused} items`);
    }
    return paused;
  }

  /**
   * Resume paused items in a batch (or all if no batchId)
   */
  resumeBatch(batchId?: string): number {
    let resumed = 0;
    this.queue.forEach(item => {
      if (batchId && item.batchId !== batchId) return;
      if (item.status === 'paused' || item.status === 'deferred') {
        item.status = 'pending';
        item.errorMessage = undefined;
        resumed++;
      }
    });
    if (resumed > 0) {
      this.saveQueue();
      logger.info(`Resumed ${resumed} items`);
    }
    return resumed;
  }

  /**
   * Defer items after network failures — user or auto-resume later
   */
  deferPending(batchId?: string): number {
    let deferred = 0;
    this.queue.forEach(item => {
      if (batchId && item.batchId !== batchId) return;
      if (item.status === 'pending') {
        item.status = 'deferred';
        deferred++;
      }
    });
    if (deferred > 0) {
      this.saveQueue();
      logger.info(`Deferred ${deferred} items`);
    }
    return deferred;
  }

  /**
   * Clear completed items older than specified age (in milliseconds)
   */
  clearCompleted(olderThanMs: number = 24 * 60 * 60 * 1000): number {
    const now = Date.now();
    const initialLength = this.queue.length;

    this.queue = this.queue.filter(item => {
      if (item.status === 'completed' && item.completedAt) {
        return (now - item.completedAt) < olderThanMs;
      }
      return true;
    });

    const removed = initialLength - this.queue.length;
    if (removed > 0) {
      this.saveQueue();
      logger.info(`Cleared ${removed} completed items`);
    }

    return removed;
  }

  /**
   * Remove item by ID
   */
  removeItem(id: string): boolean {
    const initialLength = this.queue.length;
    this.queue = this.queue.filter(item => item.id !== id);

    if (this.queue.length < initialLength) {
      this.saveQueue();
      return true;
    }

    return false;
  }

  /**
   * Clear all items (for testing)
   */
  clearAll(): void {
    this.queue = [];
    this.saveQueue();
    logger.info('Cleared all items');
  }

  /**
   * Get all items
   */
  getAllItems(): QueueItem[] {
    return [...this.queue];
  }
}

// Singleton instance
let uploadQueueInstance: UploadQueue | null = null;

export function getUploadQueue(): UploadQueue {
  if (!uploadQueueInstance) {
    uploadQueueInstance = new UploadQueue();
  }
  return uploadQueueInstance;
}
