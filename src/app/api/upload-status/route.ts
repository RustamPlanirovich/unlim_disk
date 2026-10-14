import { NextResponse, type NextRequest } from "next/server";
import { getUploadQueue } from "@/lib/upload/uploadQueue";
import { getUploadWorker } from "@/lib/upload/uploadWorker";
import { getRateLimiter } from "@/lib/upload/rateLimiter";
import { createLogger } from "@/lib/logger";
import { handleApiError } from "@/lib/api-error";
import { requireAdmin } from "@/lib/auth/access";

const logger = createLogger('upload-status');
export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { searchParams } = new URL(req.url);
    const batchId = searchParams.get('batchId');

    const queue = getUploadQueue();
    const worker = getUploadWorker();
    const rateLimiter = getRateLimiter();

    // Get queue statistics
    const stats = queue.getStats();

    // Get worker status
    const workerStatus = worker.getStatus();

    // Get rate limiter status
    const rateLimiterStatus = rateLimiter.getStatus();

    // If batchId is provided, get specific batch items
    let batchItems = null;
    if (batchId) {
      batchItems = queue.getByBatchId(batchId);
    }

    return NextResponse.json({
      stats,
      worker: {
        isRunning: workerStatus.isRunning,
        isPaused: workerStatus.isPaused,
        isOffline: workerStatus.isOffline,
        currentFile: workerStatus.currentItem ? {
          id: workerStatus.currentItem.id,
          filename: workerStatus.currentItem.filename,
          size: workerStatus.currentItem.size,
          status: workerStatus.currentItem.status,
        } : null,
      },
      rateLimiter: {
        tokens: rateLimiterStatus.tokens,
        capacity: rateLimiterStatus.capacity,
        refillRate: rateLimiterStatus.refillRate,
        inBackoff: rateLimiterStatus.inBackoff,
      },
      batchItems: batchItems ? batchItems.map(item => ({
        id: item.id,
        filename: item.filename,
        size: item.size,
        status: item.status,
        retryCount: item.retryCount,
        errorMessage: item.errorMessage,
        createdAt: item.createdAt,
        startedAt: item.startedAt,
        completedAt: item.completedAt,
      })) : null,
    });

  } catch (error) {
    return handleApiError(error, 'upload-status GET');
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json();
    const { action } = body;

    const queue = getUploadQueue();
    const worker = getUploadWorker();

    if (action === 'retry-failed') {
      const retried = queue.retryFailed();
      return NextResponse.json({ success: true, retried });
    }

    if (action === 'clear-completed') {
      const cleared = queue.clearCompleted();
      return NextResponse.json({ success: true, cleared });
    }

    if (action === 'cancel' && body.itemId) {
      const removed = queue.removeItem(body.itemId);
      return NextResponse.json({ success: removed });
    }

    if (action === 'pause') {
      worker.pause();
      const paused = queue.pauseBatch(body.batchId);
      return NextResponse.json({ success: true, paused });
    }

    if (action === 'resume') {
      const resumed = queue.resumeBatch(body.batchId);
      worker.resume();
      return NextResponse.json({ success: true, resumed });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });

  } catch (error) {
    return handleApiError(error, 'upload-status POST');
  }
}
