import { getTelegramClient } from "@/lib/telegram/client";
import { createLogger } from "@/lib/logger";

const logger = createLogger('share-text');

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const groupId = process.env['TELEGRAM_GROUP_ID'];

    if (!groupId) {
      return new Response("Missing TELEGRAM_GROUP_ID", { status: 500 });
    }

    const messageId = Number(id);
    if (!Number.isInteger(messageId) || messageId <= 0) {
      return new Response("Invalid id", { status: 400 });
    }

    const client = await getTelegramClient();
    const [message] = await client.getMessages(groupId, { ids: [messageId] });

    if (!message?.media) {
      return new Response("Not found", { status: 404 });
    }

    let filename = `note-${messageId}.txt`;
    try {
      if (message.message) {
        const metadata = JSON.parse(message.message);
        if (typeof metadata.filename === "string" && metadata.filename.length > 0) {
          filename = metadata.filename;
        }
      }
    } catch {}

    const chunks: Uint8Array[] = [];
    for await (const chunk of client.iterDownload({ file: message.media, requestSize: 1024 * 1024 })) {
      chunks.push(chunk);
    }

    const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));

    return new Response(buffer, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (error) {
    logger.error('Error sharing text file', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : "Unknown error";
    return new Response(message, { status: 500 });
  }
}
