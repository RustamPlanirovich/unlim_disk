import { NextResponse } from 'next/server';
import { getActiveGroupId } from '@/lib/groups/storage';
import { loadDiskIndex } from '@/lib/diskIndex/storage';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES } from '@/lib/books/types';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-recommendations');

function isBook(item: any): boolean {
  if (item.type !== 'file') return false;
  if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return true;
  const ext = String(item.filename || '').split('.').pop()?.toLowerCase();
  return Boolean(ext && BOOK_EXTENSIONS.includes(ext));
}

function parseJsonObject(value: string): Record<string, any> {
  const match = value.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('DeepSeek returned no JSON');
  return JSON.parse(match[0]);
}

export async function POST(req: Request) {
  try {
    const { topic, limit = 80 } = await req.json() as { topic?: string; limit?: number };
    if (!topic || topic.trim().length < 2) {
      return NextResponse.json({ error: 'topic required' }, { status: 400 });
    }

    const apiKey = process.env['DEEPSEEK_API_KEY'];
    if (!apiKey) {
      return NextResponse.json({ error: 'DEEPSEEK_API_KEY is not configured' }, { status: 400 });
    }

    const index = await loadDiskIndex(getActiveGroupId());
    const books = Object.values(index.items)
      .flat()
      .filter(isBook)
      .map((item: any) => ({
        id: item.id,
        filename: item.filename,
        author: item.author || '',
        year: item.year || '',
        tags: item.tags || [],
      }))
      .slice(0, Math.max(1, Math.min(Number(limit) || 80, 300)));

    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: process.env['DEEPSEEK_MODEL'] || 'deepseek-chat',
        temperature: 0.3,
        messages: [
          {
            role: 'system',
            content: 'Create a concise book recommendation card from provided database metadata only. Return only JSON: title, pitch, bookIds, reasons.',
          },
          {
            role: 'user',
            content: JSON.stringify({ topic: topic.trim(), books }),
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

    return NextResponse.json(parseJsonObject(content));
  } catch (error) {
    logger.error('Recommendation error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
