import { createLogger } from '@/lib/logger';
import { loadPromptSettings } from './promptSettings';
import { extractChatCompletionContent, getLlmProviderConfig, MISSING_LLM_KEY_MESSAGE, parseLlmJsonObject, requestChatCompletion } from './llmProvider';
import { FALLBACK_CATEGORY_ID, matchTaxonomyCategory, type CategoryTaxonomy } from './categoryTaxonomy';

const logger = createLogger('book-categorizer');

const LLM_TIMEOUT_MS = 90_000;
/** Фрагмента текста хватает, чтобы отличить учебник от романа. */
const MAX_SNIPPET_LENGTH = 220;

export interface CategorizeBookInput {
  id: number;
  filename: string;
  author: string;
  tags: string[];
  /** Описание или первые страницы — что есть. */
  snippet: string;
}

/**
 * Раскладывает пачку книг по готовому рубрикатору.
 *
 * Пачкой, а не по одной: на 80 тысячах книг разница между одним запросом на
 * книгу и одним на двадцать — это разница между «дорого» и «можно себе
 * позволить». Рубрикатор передаётся целиком, а ответ проверяется по нему же:
 * категорию, которой в списке нет, модель придумала, и она отбрасывается —
 * иначе вся затея снова расползлась бы на уникальные рубрики.
 *
 * Возвращает только уверенные ответы: книга, которую модель пропустила,
 * остаётся без категории и попадёт в следующий прогон.
 */
export async function classifyBooksIntoCategories(
  taxonomy: CategoryTaxonomy,
  books: CategorizeBookInput[],
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (books.length === 0) return result;

  const config = getLlmProviderConfig();
  if (!config) throw new Error(MISSING_LLM_KEY_MESSAGE);

  const prompts = loadPromptSettings();
  const user = fillTemplate(prompts.bookCategorize.user, {
    fallback: FALLBACK_CATEGORY_ID,
    categories: renderCategories(taxonomy),
    books: books.map(renderBook).join('\n'),
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  const response = await requestChatCompletion({
    messages: [
      { role: 'system', content: prompts.bookCategorize.system },
      { role: 'user', content: user },
    ],
    temperature: 0,
    responseFormat: { type: 'json_object' },
    signal: controller.signal,
  }, config).finally(() => clearTimeout(timeout));

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`${config.label} error ${response.status}: ${text.slice(0, 200)}`);
  }

  const content = extractChatCompletionContent(await response.json());
  if (!content) return result;

  const parsed = parseLlmJsonObject(content);
  const items = parsed['items'];
  if (!Array.isArray(items)) return result;

  const requested = new Set(books.map(book => book.id));
  let unknown = 0;
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const id = Number(record['id']);
    if (!Number.isInteger(id) || !requested.has(id)) continue;
    const category = matchTaxonomyCategory(taxonomy, record['category']);
    if (!category) {
      unknown += 1;
      continue;
    }
    result.set(id, category);
  }

  if (unknown > 0 || result.size < books.length) {
    logger.info('Categorized batch with gaps', { books: books.length, assigned: result.size, unknownCategories: unknown });
  }
  return result;
}

function renderCategories(taxonomy: CategoryTaxonomy): string {
  return taxonomy.categories
    .map(category => `${category.id} | ${category.name}${category.description ? ` — ${category.description}` : ''}`)
    .join('\n');
}

function renderBook(book: CategorizeBookInput): string {
  const parts = [
    String(book.id),
    book.filename,
    book.author || '-',
  ];
  const tags = book.tags.slice(0, 6).join(', ');
  if (tags) parts.push(tags);
  const snippet = book.snippet.replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET_LENGTH);
  if (snippet) parts.push(snippet);
  return parts.join(' | ');
}

function fillTemplate(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.split(`{{${key}}}`).join(value),
    template,
  );
}
