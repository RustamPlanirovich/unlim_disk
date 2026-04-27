import { NextRequest, NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { getActiveGroupId } from "@/lib/groups/storage";
import { createLogger } from "@/lib/logger";
import { Buffer } from "buffer";

export const dynamic = 'force-dynamic';

const logger = createLogger('ReadTextAPI');

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const groupId = searchParams.get('groupId') || getActiveGroupId();

    if (!id || !groupId) {
      return NextResponse.json({ error: "Missing params" }, { status: 400 });
    }

    const messageId = Number(id);
    if (!Number.isInteger(messageId)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    // Since this route is NOT in PUBLIC_API_PREFIXES, 
    // it is already protected by middleware.ts.
    // So we know the user is authenticated.

    const client = await getTelegramClient();
    const messages = await client.getMessages(groupId, { ids: [messageId] });

    if (messages.length === 0 || !messages[0] || !messages[0].media) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const media = messages[0].media;
    let buffer = Buffer.alloc(0);

    for await (const chunk of client.iterDownload({ file: media, requestSize: 1024 * 1024 })) {
      buffer = Buffer.concat([buffer, chunk]);
    }

    const text = buffer.toString('utf-8');

    return new NextResponse(text, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store, max-age=0',
      },
    });

  } catch (error) {
    logger.error('Error reading text file', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
