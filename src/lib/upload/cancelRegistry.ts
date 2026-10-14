import { processSingleton } from '@/lib/core/processSingleton';
const CANCELED_UPLOAD_TTL_MS = 6 * 60 * 60 * 1000;

const canceledUploads = processSingleton('canceledUploads', () => new Map<string, number>());

function pruneCanceledUploads(): void {
  const cutoff = Date.now() - CANCELED_UPLOAD_TTL_MS;
  for (const [uploadId, canceledAt] of canceledUploads.entries()) {
    if (canceledAt < cutoff) canceledUploads.delete(uploadId);
  }
}

export function requestUploadCancellation(uploadId: string): void {
  pruneCanceledUploads();
  canceledUploads.set(uploadId, Date.now());
}

export function isUploadCancellationRequested(uploadId: string): boolean {
  pruneCanceledUploads();
  return canceledUploads.has(uploadId);
}
