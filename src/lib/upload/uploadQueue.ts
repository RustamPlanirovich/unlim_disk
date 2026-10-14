/**
 * The shape of a row in the old server-side bulk-upload queue.
 *
 * The queue itself is gone: `/api/bulk-upload` and `/api/upload-status` lost
 * their last caller when the bulk-upload screens were removed, and the worker
 * behind them only ever ran for those routes. Uploads go through
 * `/api/upload` and the chunk sessions now.
 *
 * The type stays because lib/state/db still carries the one-time import of the
 * legacy `upload-queue.json` into the `upload_queue` table, and that migration
 * has to keep compiling for installations that have not run it yet. When it is
 * retired, this file goes with it.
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
