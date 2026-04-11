import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const isDownload = searchParams.get('download') === 'true';
    const filename = searchParams.get('filename') || 'file';
    const groupId = process.env.TELEGRAM_GROUP_ID;

    if (!id || !groupId) return new Response("Missing params", { status: 400 });

    const client = await getTelegramClient();
    const messages = await client.getMessages(groupId, { ids: [Number(id)] });
    const message = messages[0];

    if (!message || !message.media) return new Response("Not found", { status: 404 });

    const doc = message.media.document;
    const mimeType = doc?.mimeType || 'application/octet-stream';
    const size = doc?.size ? doc.size.toString() : '';

    // Create readable stream from iterDownload
    const stream = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of client.iterDownload({ file: message.media })) {
            controller.enqueue(chunk);
          }
          controller.close();
        } catch (e) {
          controller.error(e);
        }
      }
    });

    const headers: Record<string, string> = {
      'Content-Type': mimeType,
      'Content-Disposition': isDownload ? `attachment; filename="${encodeURIComponent(filename)}"` : `inline`,
      'Cache-Control': 'public, max-age=86400',
    };
    if (size) headers['Content-Length'] = size;

    return new Response(stream, { headers });

  } catch (error: any) {
    console.error("Stream Error:", error);
    return new Response(error.message, { status: 500 });
  }
}
