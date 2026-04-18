import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { ValidationError } from "@/lib/validation";

export async function OPTIONS(req: Request) {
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
    const groupId = process.env.TELEGRAM_GROUP_ID;

    if ((!id && !idsParam) || !groupId) {
      return new Response("Missing params", { status: 400 });
    }

    const client = await getTelegramClient();

    let targetIds: number[] = [];
    if (idsParam) {
      targetIds = idsParam.split(',').map(Number);
    } else if (id) {
      targetIds = [Number(id)];
    }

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
    } catch(e) {}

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
            for await (const chunk of client.iterDownload({ file: msg.media } as any)) {
              controller.enqueue(chunk);
            }
          }
          controller.close();
        } catch (e) {
          console.error("[Stream API] Stream error:", e);
          controller.error(e);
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

    console.log('[Stream API] Sending response with headers:', headers);
    return new Response(stream, { headers });

  } catch (error) {
    console.error("[Stream API] Error:", error);
    if (error instanceof Error) {
      console.error("[Stream API] Error stack:", error.stack);
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
