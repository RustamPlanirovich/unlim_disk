import { createLogger } from '@/lib/logger';

const logger = createLogger('ai-metadata-provider');

export interface BookEnrichmentInput {
  title: string;
  author: string;
  year: string;
  description: string;
  category: string;
  path: string;
  extractedText: string;
  tags: string[];
}

export interface BookEnrichmentResult {
  description?: string;
  tags?: string[];
  category?: string;
  language?: string;
}

export function isAiMetadataProviderEnabled(): boolean {
  return Boolean(process.env['DEEPSEEK_API_KEY']);
}

export async function enrichBookMetadata(input: BookEnrichmentInput): Promise<BookEnrichmentResult | null> {
  const apiKey = process.env['DEEPSEEK_API_KEY'];
  if (!apiKey) return null;
  const model = process.env['DEEPSEEK_MODEL'] || 'deepseek-chat';
  const prompt = buildPrompt(input);

  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'Ты — библиотечный редактор. Возвращаешь только JSON.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`DeepSeek error ${response.status}: ${text.slice(0, 200)}`);
  }

  const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) return null;
  const parsed = parseJsonObject(content);

  const result: BookEnrichmentResult = {};
  if (typeof parsed['description'] === 'string') {
    const description = String(parsed['description']).trim();
    if (description) result.description = description.slice(0, 4000);
  }
  if (Array.isArray(parsed['tags'])) {
    const tags = parsed['tags']
      .map(value => String(value || '').trim())
      .filter(Boolean)
      .slice(0, 12);
    if (tags.length > 0) result.tags = tags;
  }
  if (typeof parsed['category'] === 'string') {
    const category = String(parsed['category']).trim();
    if (category) result.category = category.slice(0, 160);
  }
  if (typeof parsed['language'] === 'string') {
    const language = String(parsed['language']).trim();
    if (language) result.language = language.slice(0, 16);
  }

  if (Object.keys(result).length === 0) {
    logger.warn('AI metadata returned empty result', { title: input.title });
    return null;
  }
  return result;
}

function buildPrompt(input: BookEnrichmentInput): string {
  const sections = [
    `Название: ${input.title}`,
    input.author ? `Автор: ${input.author}` : '',
    input.year ? `Год: ${input.year}` : '',
    input.category ? `Категория: ${input.category}` : '',
    input.path ? `Путь: ${input.path}` : '',
    input.tags.length > 0 ? `Существующие теги: ${input.tags.join(', ')}` : '',
    input.description ? `Существующее описание: ${input.description.slice(0, 600)}` : '',
    input.extractedText ? `Фрагмент текста: ${input.extractedText.slice(0, 1500)}` : '',
  ].filter(Boolean).join('\n');

  return [
    'Сгенерируй недостающие метаданные книги. Если данных мало — верни пустые поля.',
    'Верни строго JSON со схемой:',
    '{ "description": string, "tags": string[], "category": string, "language": string }',
    'description: 2–4 предложения о книге, без цитат и markdown.',
    'tags: 3–8 коротких тегов (одно-два слова).',
    'category: одна короткая категория (например "Программирование", "Психология").',
    'language: ISO-код языка книги ("ru", "en", ...).',
    'Не выдумывай факты. Если не уверен — оставь поле пустой строкой или пустым массивом.',
    '',
    sections,
  ].join('\n');
}

function parseJsonObject(value: string): Record<string, unknown> {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced?.[1]?.trim() || trimmed;
  try {
    return JSON.parse(candidate);
  } catch {}
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('DeepSeek returned no JSON');
  return JSON.parse(candidate.slice(start, end + 1));
}
