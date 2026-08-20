import { NextResponse, type NextRequest } from 'next/server';
import { getTelegramClient } from '@/lib/telegram/client';
import { invalidateMessageCache } from '@/lib/telegram/messageCache';
import {
  deleteSession,
  getAllSessionChunkIds,
  getSession,
  markSessionCanceled,
} from '@/lib/upload/chunkSessions';
import { requestUploadCancellation } from '@/lib/upload/cancelRegistry';
import { removeItems } from '@/lib/diskIndex/operations';
import { logUploadEvent } from '@/lib/upload/uploadLog';
import { handleApiError } from '@/lib/api-error';
import { resolvePersonalScope } from '@/lib/userspace/guard';
import { releaseQuotaOwnedBy } from '@/lib/userspace/quota';
import { isInsidePath } from '@/lib/userspace/paths';

const DELETE_BATCH_SIZE = 100;

/**
 * Cancels one of the caller's own chunked uploads and gives the quota back.
 *
 * An upload id is a string the client chose, so it proves nothing on its own.
 * Ownership is established from the session's path, which was confined to this
 * caller's home when the first chunk arrived — an id naming somebody else's
 * session is answered as if it did not exist.
 */
export async function POST(req: NextRequest) {
  try {
    const resolved = await resolvePersonalScope(req);
    if (!resolved.ok) return resolved.response;
    const { scope } = resolved;

    const body: unknown = await req.json();
    const rawUploadId = (body as { uploadId?: unknown }).uploadId;
    const uploadId = typeof rawUploadId === 'string' ? rawUploadId.trim() : '';
    if (!uploadId) {
      return NextResponse.json({ error: 'uploadId required' }, { status: 400 });
    }

    const session = getSession(uploadId);
    if (session && !isInsidePath(session.path, scope.homePath)) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    requestUploadCancellation(uploadId);
    // Released whether or not a session exists: an upload that failed before its
    // first chunk landed still left a reservation behind, and that is precisely
    // the case where a user would retry and find their own space taken.
    const released = await releaseQuotaOwnedBy(scope.owner, uploadId);

    if (!session) {
      return NextResponse.json({ success: true, uploadId, deletedChunks: 0, quotaReleased: released });
    }

    const chunkIds = [...new Set(getAllSessionChunkIds(uploadId))];
    markSessionCanceled(uploadId);

    try {
      if (chunkIds.length > 0) {
        const client = await getTelegramClient();
        for (let i = 0; i < chunkIds.length; i += DELETE_BATCH_SIZE) {
          await client.deleteMessages(scope.groupId, chunkIds.slice(i, i + DELETE_BATCH_SIZE), { revoke: true });
        }
      }
    } catch (error) {
      logUploadEvent('error', 'Failed to delete canceled personal upload chunks', {
        uploadId,
        filename: session.filename,
        path: session.path,
        chunks: chunkIds.length,
        message: error instanceof Error ? error.message : String(error),
      });
      return NextResponse.json({ error: 'Failed to delete uploaded chunks from Telegram' }, { status: 502 });
    }

    await removeItems(scope.groupId, chunkIds);
    deleteSession(uploadId);
    invalidateMessageCache();

    return NextResponse.json({
      success: true,
      uploadId,
      deletedChunks: chunkIds.length,
      quotaReleased: released,
    });
  } catch (error) {
    return handleApiError(error, 'my/upload/cancel POST');
  }
}
