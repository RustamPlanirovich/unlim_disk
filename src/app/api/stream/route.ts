import { getTelegramClient } from "@/lib/telegram/client";
import { getActiveGroupId } from "@/lib/groups/storage";
import { createLogger } from "@/lib/logger";
import { verifyAppSessionCookie } from "@/lib/auth/session";
import { loadDiskIndex } from "@/lib/diskIndex/storage";
import type { DiskIndexItem } from "@/lib/diskIndex/types";
import { validateShareToken } from "@/lib/shareTokens/storage";

const logger = createLogger('StreamAPI');

function getRequestedIds(id: string | null, idsParam: string | null): number[] {
  if (idsParam) {
    return idsParam.split(',').map(Number).filter(Number.isInteger);
  }

  if (!id) {
    return [];
  }

  const parsed = Number(id);
  return Number.isInteger(parsed) ? [parsed] : [];
}

function getSharedFile(items: DiskIndexItem[], targetIds: number[]) {
  return items.find((item): item is Extract<DiskIndexItem, { type: 'file' }> => {
    if (item.type !== 'file') return false;
    if (item.isChunked && item.chunkIds?.length) {
      return item.chunkIds.length === targetIds.length && item.chunkIds.every((chunkId, index) => chunkId === targetIds[index]);
    }
    return targetIds.length === 1 && item.id === targetIds[0];
  });
}

async function authorizeStreamAccess(req: Request, groupId: string, targetIds: number[]): Promise<boolean> {
  const session = req.headers.get('cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('ud_session='))
    ?.slice('ud_session='.length);

  if (await verifyAppSessionCookie(session)) {
    return true;
  }

  const token = new URL(req.url).searchParams.get('token');
  if (!token) {
    return false;
  }

  const shareToken = validateShareToken(token);
  if (!shareToken || shareToken.groupId !== groupId) {
    return false;
  }

  const index = await loadDiskIndex(shareToken.groupId);
  const items = index.items[shareToken.folderPath] ?? [];
  return Boolean(getSharedFile(items, targetIds));
}

export async function OPTIONS() {
  return new Response(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type',
    }
  });
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const idsParam = searchParams.get('ids');
    const isDownload = searchParams.get('download') === 'true';
    const filename = searchParams.get('filename') || 'file';
    const groupIdParam = searchParams.get('groupId');
    const groupId = groupIdParam || getActiveGroupId();

    if ((!id && !idsParam) || !groupId) {
      return new Response("Missing params", { status: 400 });
    }

    const targetIds = getRequestedIds(id, idsParam);
    if (targetIds.length === 0) {
      return new Response("Invalid params", { status: 400 });
    }

    if (!await authorizeStreamAccess(req, groupId, targetIds)) {
      return new Response("Not authenticated", { status: 401 });
    }

    const client = await getTelegramClient();
    const messages = await client.getMessages(groupId, { ids: targetIds });

    // Order to match targetIds (for strict chronological playback)
    const messageMap = new Map();
    messages.forEach(m => { if (m) messageMap.set(m.id, m); });
    const orderedMessages = targetIds.map(tid => messageMap.get(tid)).filter(Boolean);

    if (orderedMessages.length === 0) {
      return new Response("Not found", { status: 404 });
    }

    const firstMessage = orderedMessages[0];
    if (!firstMessage.media) {
      return new Response("Not found", { status: 404 });
    }

    const doc = firstMessage.media.document;
    const mimeType = doc?.mimeType || 'application/octet-stream';

    let totalSize = 0;
    let explicitSize = false;

    try {
      if (firstMessage.message) {
        const parsed = JSON.parse(firstMessage.message);
        if (parsed.originalSize) {
           totalSize = parsed.originalSize;
           explicitSize = true;
        }
      }
    } catch {}

    if (!explicitSize) {
      orderedMessages.forEach(m => {
        if (m.media?.document?.size) {
           totalSize += Number(m.media.document.size);
        }
      });
    }

    // Create readable stream sequentially pipelining all messages
    const stream = new ReadableStream({
      async start(controller) {
        try {
          for (const msg of orderedMessages) {
            if (!msg.media) continue;
            for await (const chunk of client.iterDownload({ file: msg.media, requestSize: 1024 * 1024 })) {
              controller.enqueue(chunk);
            }
          }
          controller.close();
        } catch (error) {
          logger.error('Stream error', { message: error instanceof Error ? error.message : String(error) });
          controller.error(error);
        }
      }
    });

    const headers: Record<string, string> = {
      'Content-Type': mimeType,
      'Content-Disposition': isDownload ? `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` : `inline`,
      'Cache-Control': 'public, max-age=86400',
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Range',
    };
    if (totalSize > 0) headers['Content-Length'] = totalSize.toString();

    return new Response(stream, { headers });

  } catch (error) {
    logger.error('Error', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
