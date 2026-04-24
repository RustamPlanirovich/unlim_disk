import { getTelegramClient } from '../telegram/client';
import { CustomFile } from 'telegram/client/uploads';
import { addCachedMessages } from '../telegram/messageCache';
import { getRateLimiter } from './rateLimiter';
import { getUploadQueue, type QueueItem } from './uploadQueue';

/**
 * Background worker for processing upload queue
 * Runs continuously, polling queue every 500ms
 * Handles FloodWaitError and graceful shutdown
 *
 * OPTIMIZED: Limits concurrent uploads and cleans up resources
 */

const POLL_INTERVAL_MS = 500;
const MAX_RETRIES = 3;
const MAX_CONCURRENT_UPLOADS = 2; // Limit simultaneous uploads to prevent memory bloat

class UploadWorker {
  private isRunning = false;
  private isShuttingDown = false;
  private currentItem: QueueItem | null = null;
  private activeUploads = 0; // Track concurrent uploads
  private uploadPromises: Set<Promise<void>> = new Set(); // Track active upload promises

  async start(): Promise<void> {
    if (this.isRunning) {
      console.log('[UploadWorker] Already running');
      return;
    }

    this.isRunning = true;
    this.isShuttingDown = false;

    console.log('[UploadWorker] Started');

    // Register graceful shutdown handlers
    process.on('SIGTERM', () => this.shutdown());
    process.on('SIGINT', () => this.shutdown());

    // Main processing loop
    while (this.isRunning && !this.isShuttingDown) {
      try {
        await this.processNext();
      } catch (err) {
        console.error('[UploadWorker] Error in processing loop:', err);
      }

      await this.sleep(POLL_INTERVAL_MS);
    }

    console.log('[UploadWorker] Stopped');
  }

  private async processNext(): Promise<void> {
    // Limit concurrent uploads
    if (this.activeUploads >= MAX_CONCURRENT_UPLOADS) {
      return; // Wait for current uploads to finish
    }

    const queue = getUploadQueue();
    const item = queue.getNextPending();

    if (!item) {
      return; // No pending items
    }

    this.activeUploads++;
    this.currentItem = item;
    queue.updateStatus(item.id, 'processing');

    let uploadPromise: Promise<void> | null = null;

    uploadPromise = (async () => {
      try {
        await this.uploadItem(item);
        queue.updateStatus(item.id, 'completed');
        console.log(`[UploadWorker] Completed: ${item.filename}`);
      } catch (err: any) {
        const errorMessage = err.message || String(err);

        if (item.retryCount < MAX_RETRIES) {
          queue.updateStatus(item.id, 'pending', errorMessage);
          console.warn(`[UploadWorker] Failed (will retry): ${item.filename} - ${errorMessage}`);
        } else {
          queue.updateStatus(item.id, 'failed', errorMessage);
          console.error(`[UploadWorker] Failed permanently: ${item.filename} - ${errorMessage}`);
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

  private async uploadItem(item: QueueItem): Promise<void> {
    const groupId = process.env.TELEGRAM_GROUP_ID;
    if (!groupId) {
      throw new Error('TELEGRAM_GROUP_ID not configured');
    }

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
      const sentMessage = await client.sendFile(groupId, {
        file: customFile,
        caption: metadataStr,
        forceDocument: true,
      });

      if (sentMessage) {
        addCachedMessages([sentMessage as any]);
      }

      // Clean up temp file after successful upload
      await this.cleanupTempFile(item);

    } catch (err: any) {
      if (err.errorMessage === 'FLOOD_WAIT' || err.message?.includes('FLOOD_WAIT')) {
        const waitSeconds = err.seconds || 60;
        console.warn(`[UploadWorker] FloodWaitError: waiting ${waitSeconds}s`);
        rateLimiter.applyBackoff(waitSeconds);
        await this.sleep(waitSeconds * 1000);
        throw err; // Will retry
      }
      throw err;
    }
  }

  private async readFileData(item: QueueItem): Promise<Buffer> {
    const fs = await import('fs');
    const path = await import('path');

    const TEMP_DIR = path.join(process.cwd(), 'data', 'temp-uploads');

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

      const TEMP_DIR = path.join(process.cwd(), 'data', 'temp-uploads');

      if (!item.batchId) return;

      const mappingPath = path.join(TEMP_DIR, `${item.batchId}_mapping.json`);
      if (!fs.existsSync(mappingPath)) return;

      const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf-8'));
      const tempPath = mapping[item.id];

      if (tempPath && fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
        console.log(`[UploadWorker] Cleaned up temp file: ${tempPath}`);
      }

      // Remove from mapping
      delete mapping[item.id];

      // If mapping is empty, delete mapping file
      if (Object.keys(mapping).length === 0) {
        fs.unlinkSync(mappingPath);
        console.log(`[UploadWorker] Cleaned up mapping file: ${mappingPath}`);
      } else {
        fs.writeFileSync(mappingPath, JSON.stringify(mapping, null, 2));
      }
    } catch (err) {
      console.warn('[UploadWorker] Failed to cleanup temp file:', err);
    }
  }

  private async shutdown(): Promise<void> {
    if (this.isShuttingDown) {
      return;
    }

    console.log('[UploadWorker] Shutting down gracefully...');
    this.isShuttingDown = true;

    // Wait for all active uploads to finish (with timeout)
    const timeout = 60000; // 60 seconds for multiple uploads
    const startTime = Date.now();

    while (this.uploadPromises.size > 0 && (Date.now() - startTime) < timeout) {
      // Wait for any upload to complete
      await Promise.race([
        ...Array.from(this.uploadPromises),
        this.sleep(100)
      ]);
    }

    // If still have active uploads, mark them as interrupted
    if (this.uploadPromises.size > 0) {
      console.warn(`[UploadWorker] Shutdown timeout - ${this.uploadPromises.size} uploads may be incomplete`);
      if (this.currentItem) {
        const queue = getUploadQueue();
        queue.updateStatus(this.currentItem.id, 'pending', 'Interrupted by shutdown');
      }
    }

    // Clean up resources
    this.uploadPromises.clear();
    this.activeUploads = 0;
    this.isRunning = false;

    console.log('[UploadWorker] Shutdown complete');
  }

  stop(): void {
    this.shutdown();
  }

  getStatus(): { isRunning: boolean; currentItem: QueueItem | null; activeUploads: number } {
    return {
      isRunning: this.isRunning,
      currentItem: this.currentItem,
      activeUploads: this.activeUploads,
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Singleton instance
let workerInstance: UploadWorker | null = null;

export function getUploadWorker(): UploadWorker {
  if (!workerInstance) {
    workerInstance = new UploadWorker();
  }
  return workerInstance;
}

// Auto-start worker in production (not in development to avoid issues with hot reload)
if (process.env.NODE_ENV === 'production') {
  const worker = getUploadWorker();
  worker.start().catch(err => {
    console.error('[UploadWorker] Failed to start:', err);
  });
}
