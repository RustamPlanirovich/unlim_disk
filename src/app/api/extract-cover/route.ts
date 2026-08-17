import { NextRequest, NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import JSZip from "jszip";
import { createLogger } from "@/lib/logger";
import { checkItemAccess } from "@/lib/auth/access";

const logger = createLogger('extract-cover');

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const idsParam = searchParams.get('ids');
    const groupId = process.env['TELEGRAM_GROUP_ID'];

    if ((!id && !idsParam) || !groupId) {
      return new Response("Missing params", { status: 400 });
    }

    let targetIds: number[] = [];
    if (idsParam) {
      targetIds = idsParam.split(',').map(Number);
    } else if (id) {
      targetIds = [Number(id)];
    }

    if (!targetIds.length || targetIds.some(tid => !Number.isInteger(tid))) {
      return new Response("Invalid params", { status: 400 });
    }

    const access = await checkItemAccess(req, groupId, targetIds[0]!, { byAnyId: true });
    if (!access.ok) {
      return new Response(access.error, { status: access.status });
    }

    const client = await getTelegramClient();

    const messages = await client.getMessages(groupId, { ids: targetIds });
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

    // Download file chunks
    const chunks: Buffer[] = [];
    for (const msg of orderedMessages) {
      if (!msg.media) continue;
      for await (const chunk of client.iterDownload({ file: msg.media } as any)) {
        chunks.push(Buffer.from(chunk));
      }
    }

    const fileBuffer = Buffer.concat(chunks);

    // Extract cover based on file type
    if (mimeType === 'application/epub+zip') {
      const result = await extractEpubCover(fileBuffer);
      if (result) {
        return new Response(new Uint8Array(result.buffer), {
          headers: {
            'Content-Type': result.mimeType,
            'Cache-Control': 'public, max-age=86400',
          }
        });
      }
    } else if (mimeType === 'application/pdf') {
      return new Response(new Uint8Array(fileBuffer), {
        headers: {
          'Content-Type': 'application/pdf',
          'Cache-Control': 'public, max-age=86400',
        }
      });
    }

    return new Response("No cover found", { status: 404 });

  } catch (error) {
    logger.error('Cover extraction error', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : 'Unknown error';
    return new Response(message, { status: 500 });
  }
}

async function extractEpubCover(buffer: Buffer): Promise<{ buffer: Buffer; mimeType: string } | null> {
  try {
    const zip = await JSZip.loadAsync(buffer);

    // Try to find cover image in common locations
    const coverPaths = [
      'cover.jpg', 'cover.jpeg', 'cover.png',
      'OEBPS/cover.jpg', 'OEBPS/cover.jpeg', 'OEBPS/cover.png',
      'OEBPS/images/cover.jpg', 'OEBPS/images/cover.jpeg', 'OEBPS/images/cover.png',
      'OPS/cover.jpg', 'OPS/cover.jpeg', 'OPS/cover.png',
      'OPS/images/cover.jpg', 'OPS/images/cover.jpeg', 'OPS/images/cover.png',
    ];

    // Try exact paths first
    for (const path of coverPaths) {
      const file = zip.file(path);
      if (file) {
        const imageBuffer = await file.async('nodebuffer');
        const mimeType = path.endsWith('.png') ? 'image/png' : 'image/jpeg';
        return { buffer: imageBuffer, mimeType };
      }
    }

    // Parse content.opf to find cover
    const opfFile = Object.keys(zip.files).find(name => name.endsWith('.opf'));
    if (opfFile) {
      const opfContent = await zip.file(opfFile)?.async('string');
      if (opfContent) {
        // Look for cover reference in OPF
        const coverMatch = opfContent.match(/href="([^"]*(?:cover|Cover)[^"]*)"/i);
        if (coverMatch) {
          const coverPath = coverMatch[1];
          const opfDir = opfFile.substring(0, opfFile.lastIndexOf('/') + 1);
          const fullPath = opfDir + coverPath;

          const file = zip.file(fullPath);
          if (file) {
            const imageBuffer = await file.async('nodebuffer');
            const mimeType = fullPath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
            return { buffer: imageBuffer, mimeType };
          }
        }
      }
    }

    // Fallback: find any image file with "cover" in the name
    const coverFile = Object.keys(zip.files).find(name =>
      /cover/i.test(name) && /\.(jpg|jpeg|png)$/i.test(name)
    );

    if (coverFile) {
      const file = zip.file(coverFile);
      if (file) {
        const imageBuffer = await file.async('nodebuffer');
        const mimeType = coverFile.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
        return { buffer: imageBuffer, mimeType };
      }
    }

    return null;
  } catch (error) {
    logger.error('EPUB cover extraction failed', { message: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
