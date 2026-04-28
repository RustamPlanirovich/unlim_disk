import { NextResponse } from "next/server";
import {
  getSession,
  getCompletedChunkIds,
  getAllSessionChunkIds,
  updateSessionTotalChunks,
  markSessionCompleted,
  markSessionFailed,
} from "@/lib/upload/chunkSessions";
import { addItem } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";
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
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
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

    try {
      addItem(groupId, {
        id: firstChunkId,
        type: "file",
        filename: session.filename,
        path: session.path,
        size: session.originalSize,
        mimeType: session.mimeType,
        date: Math.floor(Date.now() / 1000),
        isChunked: true,
        chunkIds,
      });
    } catch (indexErr) {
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

    return NextResponse.json({ success: true, chunkIds });
  } catch (error) {
    return handleApiError(error, 'upload/finalize POST');
  }
}
