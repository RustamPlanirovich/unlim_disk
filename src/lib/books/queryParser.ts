import { getCachedSearchMeta, setSearchMetaValue } from './searchDb';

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
  return Boolean(process.env['DEEPSEEK_API_KEY']);
}

export async function expandQueryWithLlm(query: string): Promise<{ expandedQuery: string; synonyms: string[] } | null> {
  const apiKey = process.env['DEEPSEEK_API_KEY'];
  if (!apiKey) return null;

  const cacheKey = `query-expand:${query.toLowerCase().slice(0, 200)}`;
  const cached = getCachedSearchMeta(cacheKey);
  if (cached && Date.now() - cached.updatedAt < QUERY_PARSER_CACHE_TTL_MS) {
    try {
      const parsed = JSON.parse(cached.value) as { expandedQuery: string; synonyms: string[] };
      return parsed;
    } catch {}
  }

  const model = process.env['DEEPSEEK_MODEL'] || 'deepseek-chat';
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'Ты помогаешь книжному поиску. Возвращаешь только JSON.' },
        { role: 'user', content: buildExpandPrompt(query) },
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' },
    }),
  });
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
  return [
    `Запрос пользователя: "${query}"`,
    'Расширь его синонимами и смежными темами на русском и английском.',
    'Верни JSON: { "expandedQuery": "строка с ключевыми словами через пробел", "synonyms": ["..."] }',
    'Не выдумывай авторов и конкретные книги. Только темы и термины.',
  ].join('\n');
}
