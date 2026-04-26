import { NextResponse } from "next/server";
import {
  getSession,
  getCompletedChunkIds,
  markSessionCompleted,
  markSessionFailed,
} from "@/lib/upload/chunkSessions";
import { addItem } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";
import { logUploadEvent } from "@/lib/upload/uploadLog";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";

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

    const chunkIds = getCompletedChunkIds(session);
    if (!chunkIds) {
      const received = Object.keys(session.chunkMessageIds).length;
      return NextResponse.json(
        { error: "Not all chunks uploaded", received, total: session.totalChunks },
        { status: 409 }
      );
    }

    try {
      addItem(groupId, {
        id: chunkIds[0],
        type: "file",
        filename: session.filename,
        path: session.path,
        size: session.originalSize,
        mimeType: session.mimeType,
        date: Math.floor(Date.now() / 1000),
        isChunked: true,
        chunkIds,
      });

      markSessionCompleted(uploadId);
      notifyUploadCreated(session.filename, session.path, "upload").catch(() => {});
      logUploadEvent("info", "Chunked upload finalized", {
        filename: session.filename,
        path: session.path,
        uploadId,
        chunks: chunkIds.length,
      });

      return NextResponse.json({ success: true, chunkIds });
    } catch (err: any) {
      markSessionFailed(uploadId);
      logUploadEvent("error", "Chunked upload finalize failed", {
        uploadId,
        message: err?.message || String(err),
      });
      return NextResponse.json({ error: err?.message || "Finalize failed" }, { status: 500 });
    }
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
