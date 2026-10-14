import { getTelegramClient } from '../telegram/client';
import { telegramPriorityStorage } from '../telegram/queue';
import { CustomFile } from '@/lib/telegram/gramjs';
import { addCachedMessages } from '../telegram/messageCache';
import { getRateLimiter } from './rateLimiter';
import { getUploadQueue, type QueueItem } from './uploadQueue';
import { getActiveGroupId } from '../groups/storage';
import { addItem } from '../diskIndex/operations';
import { dataPath } from '@/lib/paths';
import { loadDiskIndex } from '../diskIndex/storage';
import { logUploadEvent } from './uploadLog';
import { getBotReceiver } from '../telegram/botReceiver';
import { getFloodWaitSeconds } from '../telegram/floodWait';
import { createLogger } from '../logger';
import { WorkerLease } from '../state/lease';
import { processSingleton } from '@/lib/core/processSingleton';

const logger = createLogger('UploadWorker');

/**
 * Background worker for processing upload queue
 * Runs continuously, polling queue every 500ms
 * Handles FloodWaitError and graceful shutdown
 *
 * OPTIMIZED: Limits concurrent uploads and cleans up resources
 */

const POLL_INTERVAL_MS = 500;
const MAX_RETRIES = 3;
const MAX_CONCURRENT_UPLOADS = 2;
const NETWORK_RETRY_DELAYS_MS = [5000, 15000, 30000]; // delays between network retries
const UPLOAD_ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error(`${label} timed out after ${timeoutMs}ms`);
      (error as Error & { code?: string }).code = 'ETIMEDOUT';
      reject(error);
    }, timeoutMs);
  });

  return Promise.race([
    promise.finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    }),
    timeoutPromise,
  ]);
}

class UploadWorker {
  private isRunning = false;
  private isShuttingDown = false;
  private isPaused = false;
  private currentItem: QueueItem | null = null;
  private activeUploads = 0;
  private uploadPromises: Set<Promise<void>> = new Set();
  private networkRetryCount = 0;
  private isOffline = false;
  private readonly lease = new WorkerLease('upload-worker');

  private signalHandlersRegistered = false;

  async start(): Promise<void> {
    if (this.isRunning) {
      logger.info('Already running');
      return;
    }

    if (!this.lease.acquire()) {
      logger.info('Another process holds the upload-worker lease — skipping start');
      return;
    }

    this.isRunning = true;
    this.isShuttingDown = false;

    logger.info('Started');

    if (!this.signalHandlersRegistered) {
      this.signalHandlersRegistered = true;
      process.on('SIGTERM', () => this.shutdown());
      process.on('SIGINT', () => this.shutdown());
    }

    getBotReceiver().start().catch(err => {
      logUploadEvent('error', 'Bot receiver failed to start', { message: err instanceof Error ? err.message : String(err) });
    });

    while (this.isRunning && !this.isShuttingDown) {
      try {
        if (!this.isPaused) {
          await telegramPriorityStorage.run('low', () => this.processNext());
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error('Error in processing loop', { message });
        logUploadEvent('error', 'Upload worker processing loop error', { message });
      }

      await this.sleep(POLL_INTERVAL_MS);
    }

    logger.info('Stopped');
  }

  pause(): void {
    this.isPaused = true;
    logger.info('Paused');
  }

  resume(): void {
    this.isPaused = false;
    this.isOffline = false;
    this.networkRetryCount = 0;
    logger.info('Resumed');
  }

  private async processNext(): Promise<void> {
    if (this.activeUploads >= MAX_CONCURRENT_UPLOADS) {
      return;
    }

    const queue = getUploadQueue();
    const item = queue.getNextPending();

    if (!item) {
      return;
    }

    this.activeUploads++;
    this.currentItem = item;

    let uploadPromise: Promise<void> | null = null;

    uploadPromise = (async () => {
      try {
        await this.uploadItem(item);
        queue.updateStatus(item.id, 'completed');
        this.networkRetryCount = 0;
        this.isOffline = false;
        logger.info('Completed', { filename: item.filename });
      } catch (err: any) {
        const errorMessage = err.message || String(err);
        const isNetworkError = this.isNetworkError(err);

        if (isNetworkError) {
          await this.handleNetworkFailure(item, errorMessage, queue);
        } else if (item.retryCount < MAX_RETRIES) {
          queue.updateStatus(item.id, 'pending', errorMessage, { countAttempt: true });
          logger.warn('Failed (will retry)', { filename: item.filename, message: errorMessage });
          logUploadEvent('warn', 'Upload worker retryable failure', { filename: item.filename, path: item.path, message: errorMessage, retryCount: item.retryCount });
        } else {
          queue.updateStatus(item.id, 'failed', errorMessage);
          logger.error('Failed permanently', { filename: item.filename, message: errorMessage });
          logUploadEvent('error', 'Upload worker permanent failure', { filename: item.filename, path: item.path, message: errorMessage, retryCount: item.retryCount });
        }
      } finally {
        this.activeUploads--;
        this.currentItem = null;
        if (uploadPromise) {
          this.uploadPromises.delete(uploadPromise);
        }
      }
    })();

    this.uploadPromises.add(uploadPromise);
  }

  private isNetworkError(err: any): boolean {
    const msg = (err.message || String(err)).toLowerCase();
    return (
      msg.includes('network error') ||
      msg.includes('econnrefused') ||
      msg.includes('enotfound') ||
      msg.includes('etimedout') ||
      msg.includes('econnreset') ||
      msg.includes('fetch failed') ||
      err.code === 'ECONNREFUSED' ||
      err.code === 'ENOTFOUND' ||
      err.code === 'ETIMEDOUT' ||
      err.code === 'ECONNRESET'
    );
  }

  private async handleNetworkFailure(item: QueueItem, errorMessage: string, queue: ReturnType<typeof getUploadQueue>): Promise<void> {
    this.networkRetryCount++;
        logger.warn(`Network failure #${this.networkRetryCount}`, { filename: item.filename, message: errorMessage });

    if (this.networkRetryCount <= NETWORK_RETRY_DELAYS_MS.length) {
      const delay = NETWORK_RETRY_DELAYS_MS[this.networkRetryCount - 1] ?? NETWORK_RETRY_DELAYS_MS[NETWORK_RETRY_DELAYS_MS.length - 1] ?? 1000;
      logger.info(`Retrying in ${delay / 1000}s`, { attempt: this.networkRetryCount, max: NETWORK_RETRY_DELAYS_MS.length });
      queue.updateStatus(item.id, 'pending', `Network error, retrying... (${this.networkRetryCount}/${NETWORK_RETRY_DELAYS_MS.length})`);
      await this.sleep(delay);
    } else {
      // 3 retries exhausted — defer all pending items
      this.isOffline = true;
      this.isPaused = true;
      logger.error('Network unavailable after 3 retries — deferring all pending uploads');
      logUploadEvent('warn', 'Upload worker offline and deferred pending uploads', { filename: item.filename, path: item.path, networkRetryCount: this.networkRetryCount });
      queue.updateStatus(item.id, 'deferred', 'Network unavailable');
      queue.deferPending();
    }
  }

  private async uploadItem(item: QueueItem): Promise<void> {
    // One disk for both the message and its index row, resolved once. The send
    // used to go to the env TELEGRAM_GROUP_ID while the row went to the active
    // disk, so once those differed the row named a message id from another
    // group — and purging it later deleted an unrelated message.
    const groupId = getActiveGroupId();

    // Apply rate limiting
    const rateLimiter = getRateLimiter();
    const fileSizeMB = item.size / (1024 * 1024);
    await rateLimiter.waitForToken(fileSizeMB);

    // Prepare metadata
    const metadata: any = {
      filename: item.filename,
      path: item.path,
    };

    if (item.chunkIndex !== undefined && item.totalChunks !== undefined) {
      metadata.uploadId = item.uploadId;
      metadata.chunkIndex = item.chunkIndex;
      metadata.totalChunks = item.totalChunks;
      metadata.originalSize = item.size;
      metadata.mimeType = item.mimeType;
    }

    const metadataStr = JSON.stringify(metadata);

    // Read file from temp storage
    const buffer = await this.readFileData(item);
    const customFile = new CustomFile(item.filename, buffer.length, "", buffer);

    try {
      const client = await getTelegramClient();
      const sentMessage = await withTimeout(
        client.sendFile(groupId, {
          file: customFile,
          caption: metadataStr,
          forceDocument: true,
        }),
        UPLOAD_ATTEMPT_TIMEOUT_MS,
        'Telegram send'
      );

      if (sentMessage) {
        addCachedMessages([sentMessage as any]);

        // Update disk index for non-chunked files only
        // Chunked files are assembled by the caller after all chunks complete
        if (item.chunkIndex === undefined) {
          try {
            const doc = (sentMessage as any).media?.document;
            const size = parseInt(doc?.size || '0') || item.size;
            const mimeType = doc?.mimeType || item.mimeType;
            await addItem(groupId, {
              id: (sentMessage as any).id,
              type: 'file',
              filename: item.filename,
              path: item.path,
              size,
              mimeType,
              date: (sentMessage as any).date,
            });
          } catch (e) {
            logger.warn('Failed to update disk index', { filename: item.filename, message: e instanceof Error ? e.message : String(e) });
            logUploadEvent('warn', 'Upload worker failed to update disk index', { filename: item.filename, path: item.path, message: e instanceof Error ? e.message : String(e) });
          }
        }
      }

      // Clean up temp file after successful upload
      await this.cleanupTempFile(item);

    } catch (err: any) {
      const floodWaitSeconds = getFloodWaitSeconds(err);
      if (floodWaitSeconds !== null) {
        const waitSeconds = floodWaitSeconds;
        logger.warn(`FloodWaitError: waiting ${waitSeconds}s`, { filename: item.filename });
        logUploadEvent('warn', 'Upload worker flood wait', { filename: item.filename, path: item.path, waitSeconds });
        rateLimiter.applyBackoff(waitSeconds);
        await this.sleep(waitSeconds * 1000);
        throw err; // Will retry
      }
      if ((err?.code === 'ETIMEDOUT') || (err?.message && err.message.includes('timed out'))) {
        logUploadEvent('warn', 'Upload worker timeout', { filename: item.filename, path: item.path, message: err.message || String(err) });
      }
      throw err;
    }
  }

  private async readFileData(item: QueueItem): Promise<Buffer> {
    const fs = await import('fs');
    const path = await import('path');

    const TEMP_DIR = dataPath('temp-uploads');

    if (!item.batchId) {
      throw new Error('No batchId found for queue item');
    }

    // Read mapping file
    const mappingPath = path.join(TEMP_DIR, `${item.batchId}_mapping.json`);
    if (!fs.existsSync(mappingPath)) {
      throw new Error(`Mapping file not found: ${mappingPath}`);
    }

    const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf-8'));
    const tempPath = mapping[item.id];

    if (!tempPath || !fs.existsSync(tempPath)) {
      throw new Error(`Temp file not found: ${tempPath}`);
    }

    // Read file and immediately release reference
    const buffer = fs.readFileSync(tempPath);
    return buffer;
  }

  private async cleanupTempFile(item: QueueItem): Promise<void> {
    try {
      const fs = await import('fs');
      const path = await import('path');

      const TEMP_DIR = dataPath('temp-uploads');

      if (!item.batchId) return;

      const mappingPath = path.join(TEMP_DIR, `${item.batchId}_mapping.json`);
      if (!fs.existsSync(mappingPath)) return;

      const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf-8'));
      const tempPath = mapping[item.id];

      if (tempPath && fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      logger.info('Cleaned up temp file', { path: tempPath });
      }

      // Remove from mapping
      delete mapping[item.id];

      // If mapping is empty, delete mapping file
      if (Object.keys(mapping).length === 0) {
        fs.unlinkSync(mappingPath);
        logger.info('Cleaned up mapping file', { path: mappingPath });
      } else {
        fs.writeFileSync(mappingPath, JSON.stringify(mapping, null, 2));
      }
    } catch (err) {
      logger.warn('Failed to cleanup temp file', { filename: item.filename, message: err instanceof Error ? err.message : String(err) });
      logUploadEvent('warn', 'Upload worker temp cleanup failed', { filename: item.filename, path: item.path, message: err instanceof Error ? err.message : String(err) });
    }
  }

  private async shutdown(): Promise<void> {
    if (this.isShuttingDown) {
      return;
    }

    logger.info('Shutting down gracefully...');
    this.isShuttingDown = true;

    getBotReceiver().stop();

    const timeout = 60000;
    const startTime = Date.now();

    while (this.uploadPromises.size > 0 && (Date.now() - startTime) < timeout) {
      await Promise.race([
        ...Array.from(this.uploadPromises),
        this.sleep(100)
      ]);
    }

    if (this.uploadPromises.size > 0) {
      logger.warn(`Shutdown timeout - ${this.uploadPromises.size} uploads may be incomplete`);
      if (this.currentItem) {
        const queue = getUploadQueue();
        queue.updateStatus(this.currentItem.id, 'pending', 'Interrupted by shutdown');
      }
    }

    this.uploadPromises.clear();
    this.activeUploads = 0;
    this.isRunning = false;
    this.lease.release();
    getRateLimiter().flush();

    logger.info('Shutdown complete');
  }

  stop(): void {
    this.shutdown();
  }

  getStatus(): { isRunning: boolean; isPaused: boolean; isOffline: boolean; currentItem: QueueItem | null; activeUploads: number } {
    return {
      isRunning: this.isRunning,
      isPaused: this.isPaused,
      isOffline: this.isOffline,
      currentItem: this.currentItem,
      activeUploads: this.activeUploads,
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// One per process — see processSingleton. The lease kept a second copy from
// running, but a route in another chunk got that idle copy back here, so its
// pause and resume went to a worker that was not the one doing the work.
export function getUploadWorker(): UploadWorker {
  return processSingleton('uploadWorker', () => new UploadWorker());
}

// Auto-start worker in production (not in development to avoid issues with hot reload)
if (process.env['NODE_ENV'] === 'production') {
  const worker = getUploadWorker();
  worker.start().catch(err => {
    logger.error('Failed to start', { message: err instanceof Error ? err.message : String(err) });
  });
}
