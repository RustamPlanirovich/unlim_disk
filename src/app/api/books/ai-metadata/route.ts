import { NextResponse, type NextRequest } from 'next/server';
import { resolveGroupId } from '@/lib/groups/storage';
import { getItemById } from '@/lib/diskIndex/db';
import { createLogger } from '@/lib/logger';
import { loadPromptSettings } from '@/lib/books/promptSettings';
import { getBookExtension, extractBookText } from '@/lib/books/textExtractor';
import {
  extractChatCompletionContent, getLlmProviderConfig, MISSING_LLM_KEY_MESSAGE, parseLlmJsonObject, requestChatCompletion,
} from '@/lib/books/llmProvider';
import { ProviderTimeoutError } from '@/lib/books/providerFetch';
import { requireAdmin } from '@/lib/auth/access';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-ai-metadata');
const LLM_TIMEOUT_MS = 45_000;
const MAX_PROMPT_CHARS = 12_000;
const SUPPORTED_EXTENSIONS = new Set(['pdf', 'epub', 'fb2', 'txt', 'djvu', 'djv']);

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

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { id, groupId: requestedGroupId } = await req.json() as { id?: number; groupId?: string };
    if (!Number.isInteger(id)) {
      return NextResponse.json({ error: 'id required' }, { status: 400 });
    }

    const llmConfig = getLlmProviderConfig();
    if (!llmConfig) {
      return NextResponse.json({ error: MISSING_LLM_KEY_MESSAGE }, { status: 400 });
    }

    // Book ids are Telegram message ids: unique per disk only, so the disk has
    // to travel with the id. Without one this stays on the active disk.
    const groupId = resolveGroupId(requestedGroupId);
    if (!groupId) {
      return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    }
    const itemId = Number(id);
    const item = await getItemById(groupId, itemId);
    if (!item || item.type !== 'file') {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    const extension = getBookExtension(item.filename);
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      return NextResponse.json({ error: 'AI metadata helper supports pdf, epub, fb2, txt and djvu files' }, { status: 400 });
    }

    const messageIds = item.isChunked && item.chunkIds?.length ? item.chunkIds : [item.id];
    const sampleText = (await extractBookText(groupId, messageIds, extension).catch(() => ''))
      .slice(0, MAX_PROMPT_CHARS);

    // The deadline covers the body too. The timer that used to sit here was
    // cleared as soon as the headers arrived, so an answer that stalled
    // mid-stream held this request open with nothing left to stop it.
    const response = await requestChatCompletion({
      timeoutMs: LLM_TIMEOUT_MS,
      temperature: 0.1,
      responseFormat: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: loadPromptSettings().fileMetadata.system,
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
    }, llmConfig);

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      logger.warn('LLM request failed', { provider: llmConfig.provider, status: response.status, body: body.slice(0, 500), itemId, filename: item.filename });
      return NextResponse.json({ error: `${llmConfig.label} request failed: ${response.status}`, details: body.slice(0, 500) }, { status: 502 });
    }

    const content = extractChatCompletionContent(await response.json().catch(() => null));
    if (content === null) {
      logger.warn('LLM returned empty content', { provider: llmConfig.provider, itemId, filename: item.filename });
      return NextResponse.json({ error: `${llmConfig.label} returned an empty response` }, { status: 502 });
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = parseLlmJsonObject(content, llmConfig.label);
    } catch (error) {
      logger.warn('Failed to parse LLM JSON', {
        provider: llmConfig.provider,
        itemId,
        filename: item.filename,
        message: error instanceof Error ? error.message : String(error),
        content: content.slice(0, 500),
      });
      return NextResponse.json({ error: `${llmConfig.label} returned invalid JSON`, details: content.slice(0, 500) }, { status: 502 });
    }
    return NextResponse.json({
      filename: cleanString(parsed['filename']),
      author: cleanString(parsed['author']),
      year: cleanString(parsed['year']),
      description: cleanString(parsed['description']),
      tags: cleanTags(parsed['tags']),
    });
  } catch (error) {
    if (error instanceof ProviderTimeoutError) {
      logger.warn('LLM request timed out', { timeoutMs: error.timeoutMs });
      return NextResponse.json({ error: error.message }, { status: 504 });
    }
    logger.error('AI metadata error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
