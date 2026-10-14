import { NextRequest, NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { resolveGroupId } from "@/lib/groups/storage";
import { createLogger } from "@/lib/logger";
import { checkItemAccess } from "@/lib/auth/access";
import { Buffer } from "buffer";

export const dynamic = 'force-dynamic';

const logger = createLogger('ReadTextAPI');

/** Same ceiling as a shared text link. */
const MAX_TEXT_BYTES = 5 * 1024 * 1024;

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    // Validated, not taken as given; the editor names the disk it opened from.
    const groupId = resolveGroupId(searchParams.get('groupId'));

    if (!id || !groupId) {
      return NextResponse.json({ error: "Missing params" }, { status: 400 });
    }

    const messageId = Number(id);
    if (!Number.isInteger(messageId)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    // Middleware guarantees the caller is authenticated, but not that this
    // particular file is inside their allowed paths — ids are guessable.
    const access = await checkItemAccess(req, groupId, messageId, { byAnyId: true });
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }

    // The editor is for notes. Anything larger is read whole into memory here,
    // so one large file opened as text could take the server down.
    if ((access.item.type === 'file' ? access.item.size ?? 0 : 0) > MAX_TEXT_BYTES) {
      return NextResponse.json({ error: "File is too large to open as text" }, { status: 413 });
    }

    const client = await getTelegramClient();
    const messages = await client.getMessages(groupId, { ids: [messageId] });

    if (messages.length === 0 || !messages[0] || !messages[0].media) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const media = messages[0].media;
    // Collected and joined once; concatenating on every chunk copied the whole
    // buffer each time.
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of client.iterDownload({ file: media, requestSize: 1024 * 1024 })) {
      received += chunk.length;
      if (received > MAX_TEXT_BYTES) {
        return NextResponse.json({ error: "File is too large to open as text" }, { status: 413 });
      }
      chunks.push(Buffer.from(chunk));
    }

    const text = Buffer.concat(chunks).toString('utf-8');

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
