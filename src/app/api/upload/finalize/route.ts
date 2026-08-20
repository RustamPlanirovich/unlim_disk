import { NextResponse } from "next/server";
import {
  getSession,
  getCompletedChunkIds,
  getAllSessionChunkIds,
  updateSessionTotalChunks,
  markSessionCompleted,
  markSessionFailed,
} from "@/lib/upload/chunkSessions";
import { isUploadCancellationRequested, requestUploadCancellation } from "@/lib/upload/cancelRegistry";
import { addItem } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";
import { assertGroupCanAcceptUpload } from "@/lib/groups/limits";
import { logUploadEvent } from "@/lib/upload/uploadLog";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { handleApiError } from "@/lib/api-error";

export async function POST(req: Request) {
  try {
    const { uploadId, groupId: bodyGroupId } = await req.json();
    if (!uploadId) {
      return NextResponse.json({ error: "uploadId required" }, { status: 400 });
    }

    const groupId = bodyGroupId || getActiveGroupId();
    const session = getSession(uploadId);

    if (!session) {
      if (isUploadCancellationRequested(uploadId)) {
        return NextResponse.json({ error: "Upload canceled", canceled: true }, { status: 409 });
      }
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    if (session.status === "canceled" || isUploadCancellationRequested(uploadId)) {
      requestUploadCancellation(uploadId);
      return NextResponse.json({ error: "Upload canceled", canceled: true }, { status: 409 });
    }

    // Already finalized — idempotent
    if (session.status === "completed") {
      return NextResponse.json({ success: true, alreadyFinalized: true });
    }

    let chunkIds = getCompletedChunkIds(session);
    if (!chunkIds) {
      const recoveredChunkIds = getAllSessionChunkIds(uploadId);
      if (recoveredChunkIds.length === session.totalChunks) {
        chunkIds = recoveredChunkIds;
      } else {
        const received = recoveredChunkIds.length;
        return NextResponse.json(
          { error: "Not all chunks uploaded", received, total: session.totalChunks },
          { status: 409 }
        );
      }
    }

    const firstChunkId = chunkIds[0];
    if (firstChunkId === undefined) {
      markSessionFailed(uploadId);
      return NextResponse.json({ error: "No chunk ids found" }, { status: 500 });
    }

    if (chunkIds.length !== session.totalChunks) {
      updateSessionTotalChunks(uploadId, chunkIds.length);
      logUploadEvent("warn", "Corrected chunk session total before finalize", {
        uploadId,
        previousTotal: session.totalChunks,
        actualTotal: chunkIds.length,
      });
    }

    if (isUploadCancellationRequested(uploadId)) {
      requestUploadCancellation(uploadId);
      return NextResponse.json({ error: "Upload canceled", canceled: true }, { status: 409 });
    }

    const item = {
      id: firstChunkId,
      type: "file" as const,
      filename: session.filename,
      path: session.path,
      size: session.originalSize,
      mimeType: session.mimeType,
      date: Math.floor(Date.now() / 1000),
      isChunked: true,
      chunkIds,
    };

    let indexedItem: typeof item | undefined;
    try {
      await assertGroupCanAcceptUpload(groupId, item.size);
      addItem(groupId, item);
      indexedItem = item;
    } catch (indexErr) {
      if (indexErr instanceof Error && (indexErr as Error & { code?: string }).code === 'GROUP_STORAGE_LIMIT') {
        return NextResponse.json({
          error: "В этой группе осталось меньше 20 ГБ свободного лимита. Выберите другую группу для загрузки.",
          code: 'GROUP_STORAGE_LIMIT',
          usage: (indexErr as Error & { usage?: unknown }).usage,
        }, { status: 409 });
      }
      logUploadEvent("error", "Failed to index chunked upload", {
        uploadId,
        message: indexErr instanceof Error ? indexErr.message : String(indexErr),
      });
    }

    markSessionCompleted(uploadId);
    notifyUploadCreated(session.filename, session.path, "upload").catch(() => {});
    logUploadEvent("info", "Chunked upload finalized", {
      filename: session.filename,
      path: session.path,
      uploadId,
      chunks: chunkIds.length,
    });

    return NextResponse.json({ success: true, chunkIds, item: indexedItem });
  } catch (error) {
    return handleApiError(error, 'upload/finalize POST');
  }
}
