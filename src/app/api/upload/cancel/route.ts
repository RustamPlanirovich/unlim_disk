import { NextResponse, type NextRequest } from "next/server";
import { getActiveGroupId } from "@/lib/groups/storage";
import { getTelegramClient } from "@/lib/telegram/client";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import {
  deleteSession,
  getAllSessionChunkIds,
  getSession,
  markSessionCanceled,
} from "@/lib/upload/chunkSessions";
import { requestUploadCancellation } from "@/lib/upload/cancelRegistry";
import { getUploadQueue } from "@/lib/upload/uploadQueue";
import { removeItems } from "@/lib/diskIndex/operations";
import { logUploadEvent } from "@/lib/upload/uploadLog";
import { handleApiError } from "@/lib/api-error";
import { requireAdmin } from "@/lib/auth/access";

const DELETE_BATCH_SIZE = 100;

function toValidUploadId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function deleteTelegramMessages(groupId: string, messageIds: number[]): Promise<void> {
  if (messageIds.length === 0) return;

  const client = await getTelegramClient();
  for (let i = 0; i < messageIds.length; i += DELETE_BATCH_SIZE) {
    const batch = messageIds.slice(i, i + DELETE_BATCH_SIZE);
    await client.deleteMessages(groupId, batch, { revoke: true });
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json();
    const uploadId = toValidUploadId(body.uploadId);
    const groupId = typeof body.groupId === "string" && body.groupId.trim()
      ? body.groupId.trim()
      : getActiveGroupId();

    if (!uploadId) {
      return NextResponse.json({ error: "uploadId required" }, { status: 400 });
    }
    if (!groupId) {
      return NextResponse.json({ error: "No active group" }, { status: 400 });
    }

    requestUploadCancellation(uploadId);

    const queueRemoved = getUploadQueue().removeByUploadId(uploadId);
    const session = getSession(uploadId);

    if (!session) {
      return NextResponse.json({
        success: true,
        uploadId,
        deletedChunks: 0,
        queueRemoved,
        sessionRemoved: false,
      });
    }

    const chunkIds = [...new Set(getAllSessionChunkIds(uploadId))];
    markSessionCanceled(uploadId);

    try {
      await deleteTelegramMessages(groupId, chunkIds);
    } catch (error) {
      logUploadEvent("error", "Failed to delete canceled upload chunks from Telegram", {
        uploadId,
        filename: session.filename,
        path: session.path,
        chunks: chunkIds.length,
        message: error instanceof Error ? error.message : String(error),
      });
      return NextResponse.json(
        { error: "Failed to delete uploaded chunks from Telegram" },
        { status: 502 }
      );
    }

    await removeItems(groupId, chunkIds);
    deleteSession(uploadId);
    invalidateMessageCache();

    logUploadEvent("info", "Canceled chunked upload and cleaned up chunks", {
      uploadId,
      filename: session.filename,
      path: session.path,
      chunks: chunkIds.length,
      queueRemoved,
    });

    return NextResponse.json({
      success: true,
      uploadId,
      deletedChunks: chunkIds.length,
      queueRemoved,
      sessionRemoved: true,
    });
  } catch (error) {
    return handleApiError(error, "upload/cancel POST");
  }
}
