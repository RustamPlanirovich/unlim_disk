import { NextResponse } from 'next/server';
import JSZip from 'jszip';
import { getActiveGroupId } from '@/lib/groups/storage';
import { getTelegramClient } from '@/lib/telegram/client';
import { getItemById } from '@/lib/diskIndex/db';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-ai-metadata');
const MAX_SAMPLE_BYTES = 3 * 1024 * 1024;
const SUPPORTED_EXTENSIONS = new Set(['pdf', 'epub', 'txt', 'djvu', 'djv']);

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
    return buffer.toString('utf-8').replace(/\s+/g, ' ').slice(0, 12_000);
  }

  const printable = buffer
    .toString('latin1')
    .replace(/[^\x20-\x7EА-Яа-яЁё\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return printable.slice(0, 12_000);
}

function parseJsonObject(value: string): Record<string, any> {
  const match = value.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('DeepSeek returned no JSON');
  return JSON.parse(match[0]);
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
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
      return NextResponse.json({ error: 'AI metadata helper supports pdf, epub, txt and djvu files' }, { status: 400 });
    }

    const sample = await downloadSample(groupId, item.isChunked && item.chunkIds?.[0] ? item.chunkIds[0] : item.id);
    const sampleText = await extractSampleText(sample, extension).catch(() => '');

    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: process.env['DEEPSEEK_MODEL'] || 'deepseek-chat',
        temperature: 0.1,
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
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return NextResponse.json({ error: `DeepSeek request failed: ${response.status}`, details: body.slice(0, 500) }, { status: 502 });
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      return NextResponse.json({ error: 'DeepSeek returned an empty response' }, { status: 502 });
    }

    const parsed = parseJsonObject(content);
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
