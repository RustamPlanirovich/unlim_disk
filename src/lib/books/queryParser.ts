import { getCachedSearchMeta, setSearchMetaValue } from './searchDb';
import { loadPromptSettings } from './promptSettings';
import { getLlmProviderConfig, getLlmTimeoutMs, isLlmProviderEnabled, requestChatCompletion } from './llmProvider';

export interface ParsedQuery {
  query: string;
  filters: {
    author?: string;
    yearFrom?: number;
    yearTo?: number;
    language?: string;
  };
  expandedFromLlm: boolean;
}

const QUERY_PARSER_CACHE_TTL_MS = 60 * 60 * 1000;
/**
 * Expansion is an optional extra on a search someone is waiting for, and the
 * search goes ahead without it on any failure — so it gets a short leash
 * rather than the full LLM deadline meant for long generations.
 */
const QUERY_EXPAND_TIMEOUT_MS = 20_000;

export function parseQueryRules(input: string): ParsedQuery {
  let working = input.trim();
  const filters: ParsedQuery['filters'] = {};

  const authorMatch = working.match(/\bauthor:("([^"]+)"|(\S+))/i);
  if (authorMatch) {
    const author = authorMatch[2] ?? authorMatch[3];
    if (author) filters.author = author;
    working = working.replace(authorMatch[0], '').trim();
  }

  const langMatch = working.match(/\b(?:lang|language):([a-z]{2,3})\b/i);
  if (langMatch) {
    filters.language = langMatch[1]!.toLowerCase();
    working = working.replace(langMatch[0], '').trim();
  }

  const yearRangeMatch = working.match(/\byear:(\d{4})-(\d{4})\b/i);
  if (yearRangeMatch) {
    filters.yearFrom = Number(yearRangeMatch[1]);
    filters.yearTo = Number(yearRangeMatch[2]);
    working = working.replace(yearRangeMatch[0], '').trim();
  } else {
    const yearMatch = working.match(/\byear:(\d{4})\b/i);
    if (yearMatch) {
      filters.yearFrom = Number(yearMatch[1]);
      filters.yearTo = Number(yearMatch[1]);
      working = working.replace(yearMatch[0], '').trim();
    }
  }

  return {
    query: working.replace(/\s+/g, ' ').trim(),
    filters,
    expandedFromLlm: false,
  };
}

export function isLlmQueryParserEnabled(): boolean {
  return isLlmProviderEnabled();
}

export async function expandQueryWithLlm(query: string): Promise<{ expandedQuery: string; synonyms: string[] } | null> {
  const config = getLlmProviderConfig();
  if (!config) return null;

  const cacheKey = `query-expand:${query.toLowerCase().slice(0, 200)}`;
  const cached = getCachedSearchMeta(cacheKey);
  if (cached && Date.now() - cached.updatedAt < QUERY_PARSER_CACHE_TTL_MS) {
    try {
      const parsed = JSON.parse(cached.value) as { expandedQuery: string; synonyms: string[] };
      return parsed;
    } catch {}
  }

  const response = await requestChatCompletion({
    messages: [
      { role: 'system', content: loadPromptSettings().queryExpand.system },
      { role: 'user', content: buildExpandPrompt(query) },
    ],
    temperature: 0.2,
    responseFormat: { type: 'json_object' },
    timeoutMs: Math.min(getLlmTimeoutMs(), QUERY_EXPAND_TIMEOUT_MS),
  }, config);
  if (!response.ok) return null;
  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) return null;

  try {
    const parsed = JSON.parse(content) as { expandedQuery?: string; synonyms?: string[] };
    const result = {
      expandedQuery: typeof parsed.expandedQuery === 'string' ? parsed.expandedQuery.trim().slice(0, 400) : query,
      synonyms: Array.isArray(parsed.synonyms) ? parsed.synonyms.map(item => String(item).trim()).filter(Boolean).slice(0, 10) : [],
    };
    setSearchMetaValue(cacheKey, JSON.stringify(result));
    return result;
  } catch {
    return null;
  }
}

function buildExpandPrompt(query: string): string {
  const template = loadPromptSettings().queryExpand.user;
  return template.replace('{{query}}', query);
}
