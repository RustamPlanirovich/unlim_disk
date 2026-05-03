import { NextResponse } from 'next/server';
import JSZip from 'jszip';
import { getActiveGroupId } from '@/lib/groups/storage';
import { getTelegramClient } from '@/lib/telegram/client';
import { getItemById } from '@/lib/diskIndex/db';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-ai-metadata');
const MAX_SAMPLE_BYTES = 3 * 1024 * 1024;
const DEEPSEEK_TIMEOUT_MS = 45_000;
const SUPPORTED_EXTENSIONS = new Set(['pdf', 'epub', 'fb2', 'txt', 'djvu', 'djv']);

function getExtension(filename: string): string {
  return filename.split('.').pop()?.toLowerCase() || '';
}

function stripTags(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeTextBuffer(buffer: Buffer): string {
  const head = buffer.subarray(0, 512).toString('ascii');
  const encoding = head.match(/encoding=["']([^"']+)["']/i)?.[1]?.toLowerCase();
  if (encoding && encoding !== 'utf-8' && encoding !== 'utf8') {
    try {
      return new TextDecoder(encoding).decode(buffer);
    } catch {}
  }
  return buffer.toString('utf-8');
}

function extractFb2Text(value: string): string {
  const titleInfo = value.match(/<title-info[\s\S]*?<\/title-info>/i)?.[0] || '';
  const bookTitle = stripTags(titleInfo.match(/<book-title[\s\S]*?<\/book-title>/i)?.[0] || '');
  const authors = Array.from(titleInfo.matchAll(/<author[\s\S]*?<\/author>/gi))
    .map(match => stripTags(match[0]))
    .filter(Boolean)
    .slice(0, 4)
    .join(', ');
  const body = value.match(/<body[\s\S]*?<\/body>/i)?.[0] || value;
  const paragraphs = Array.from(body.matchAll(/<(?:p|v|subtitle|text-author)[^>]*>([\s\S]*?)<\/(?:p|v|subtitle|text-author)>/gi))
    .map(match => stripTags(match[1] || ''))
    .filter(Boolean)
    .slice(0, 180);
  return [bookTitle, authors, ...paragraphs].filter(Boolean).join('\n').slice(0, 12_000);
}

async function downloadSample(groupId: string, id: number): Promise<Buffer> {
  const client = await getTelegramClient();
  const messages = await client.getMessages(groupId, { ids: [id] });
  const message = messages[0];
  if (!message?.media) return Buffer.alloc(0);

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of client.iterDownload({ file: message.media, requestSize: 256 * 1024 })) {
    const buffer = Buffer.from(chunk);
    chunks.push(buffer);
    total += buffer.length;
    if (total >= MAX_SAMPLE_BYTES) break;
  }
  return Buffer.concat(chunks, Math.min(total, MAX_SAMPLE_BYTES));
}

async function extractSampleText(buffer: Buffer, extension: string): Promise<string> {
  if (extension === 'epub') {
    const zip = await JSZip.loadAsync(buffer);
    const htmlFiles = Object.values(zip.files)
      .filter(file => !file.dir && /\.(xhtml|html|htm)$/i.test(file.name))
      .slice(0, 3);
    const parts = await Promise.all(htmlFiles.map(file => file.async('string').then(stripTags).catch(() => '')));
    return parts.join('\n').slice(0, 12_000);
  }

  if (extension === 'txt') {
    return decodeTextBuffer(buffer).replace(/\s+/g, ' ').slice(0, 12_000);
  }

  if (extension === 'fb2') {
    return extractFb2Text(decodeTextBuffer(buffer));
  }

  const printable = buffer
    .toString('latin1')
    .replace(/[^\x20-\x7EА-Яа-яЁё\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return printable.slice(0, 12_000);
}

function parseJsonObject(value: string): Record<string, any> {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced?.[1]?.trim() || trimmed;

  try {
    return JSON.parse(candidate);
  } catch {}

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('DeepSeek returned no JSON');
  }

  return JSON.parse(candidate.slice(start, end + 1));
}

function cleanString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().replace(/\s+/g, ' ');
    if (!tag || tag.length > 64) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags.slice(0, 12);
}

export async function POST(req: Request) {
  try {
    const { id } = await req.json() as { id?: number };
    if (!Number.isInteger(id)) {
      return NextResponse.json({ error: 'id required' }, { status: 400 });
    }

    const apiKey = process.env['DEEPSEEK_API_KEY'];
    if (!apiKey) {
      return NextResponse.json({ error: 'DEEPSEEK_API_KEY is not configured' }, { status: 400 });
    }

    const groupId = getActiveGroupId();
    const itemId = Number(id);
    const item = getItemById(groupId, itemId);
    if (!item || item.type !== 'file') {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    const extension = getExtension(item.filename);
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      return NextResponse.json({ error: 'AI metadata helper supports pdf, epub, fb2, txt and djvu files' }, { status: 400 });
    }

    const sample = await downloadSample(groupId, item.isChunked && item.chunkIds?.[0] ? item.chunkIds[0] : item.id);
    const sampleText = await extractSampleText(sample, extension).catch(() => '');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DEEPSEEK_TIMEOUT_MS);
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: process.env['DEEPSEEK_MODEL'] || 'deepseek-chat',
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: 'Extract book metadata. Return only JSON with keys filename, author, year, description, tags. tags must be short Russian or English topic labels.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              filename: item.filename,
              author: item.author || '',
              year: item.year || '',
              existingTags: item.tags || [],
              sampleText,
            }),
          },
        ],
      }),
    }).finally(() => clearTimeout(timeout));

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      logger.warn('DeepSeek request failed', { status: response.status, body: body.slice(0, 500), itemId, filename: item.filename });
      return NextResponse.json({ error: `DeepSeek request failed: ${response.status}`, details: body.slice(0, 500) }, { status: 502 });
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      logger.warn('DeepSeek returned empty content', { itemId, filename: item.filename });
      return NextResponse.json({ error: 'DeepSeek returned an empty response' }, { status: 502 });
    }

    let parsed: Record<string, any>;
    try {
      parsed = parseJsonObject(content);
    } catch (error) {
      logger.warn('Failed to parse DeepSeek JSON', {
        itemId,
        filename: item.filename,
        message: error instanceof Error ? error.message : String(error),
        content: content.slice(0, 500),
      });
      return NextResponse.json({ error: 'DeepSeek returned invalid JSON', details: content.slice(0, 500) }, { status: 502 });
    }
    return NextResponse.json({
      filename: cleanString(parsed['filename']),
      author: cleanString(parsed['author']),
      year: cleanString(parsed['year']),
      description: cleanString(parsed['description']),
      tags: cleanTags(parsed['tags']),
    });
  } catch (error) {
    logger.error('AI metadata error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
