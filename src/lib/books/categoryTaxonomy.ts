import fs from 'fs';
import { dataPath } from '@/lib/paths';
import { query } from '@/lib/pg/client';
import { createLogger } from '@/lib/logger';
import { addCustomCategory, loadCustomCategories } from './categoryStorage';
import { CATEGORIES } from './types';
import { loadPromptSettings } from './promptSettings';
import { extractChatCompletionContent, getLlmProviderConfig, MISSING_LLM_KEY_MESSAGE, parseLlmJsonObject, requestChatCompletion } from './llmProvider';
import { ensureBookStore } from './bookStore';
import { processSingleton } from '@/lib/core/processSingleton';

const logger = createLogger('category-taxonomy');

/**
 * Рубрикатор библиотеки — общий список категорий, по которому потом
 * раскладываются все книги.
 *
 * Без него «AI-категоризация» вырождается в свою категорию у каждой книги:
 * модель, которую спрашивают про одну книгу, каждый раз изобретает название
 * заново, и на 80 тысячах файлов получается 80 тысяч рубрик. Поэтому список
 * категорий строится один раз по выборке из библиотеки, сохраняется здесь, и
 * дальше классификатор умеет только выбирать из него.
 *
 * Строится в два прохода: несколько черновиков по независимым выборкам, потом
 * один сводящий запрос. Одна выборка из 80 тысяч книг видит не всё, а свести
 * три черновика в один список модель умеет заметно лучше, чем угадать полный
 * рубрикатор с первого раза.
 */

const TAXONOMY_PATH = dataPath('book-taxonomy.json');

const LLM_TIMEOUT_MS = 90_000;
/** Ниже этого рубрикатор бесполезен, выше — перестаёт быть рубрикатором. */
const MIN_CATEGORIES = 8;
const MAX_CATEGORIES = 32;
const MAX_NAME_LENGTH = 40;
const MAX_DESCRIPTION_LENGTH = 200;
/** Книг в одном черновом запросе. Названия короткие, но их много. */
const DRAFT_SAMPLE_SIZE = 400;
const DEFAULT_DRAFT_ROUNDS = 3;
/**
 * Bounds on one build: every round is a paid request whose prompt grows with
 * the sample. Exported so the route that takes them from a query string
 * refuses the same values this clamps.
 */
export const MAX_TAXONOMY_ROUNDS = 6;
export const MIN_TAXONOMY_SAMPLE_SIZE = 50;
export const MAX_TAXONOMY_SAMPLE_SIZE = 2000;
/** Куда попадает книга, не подошедшая ни к одной категории. */
export const FALLBACK_CATEGORY_ID = 'other';

export interface TaxonomyCategory {
  /** id категории в каталоге — именно он лежит в `items.category`. */
  id: string;
  name: string;
  description: string;
}

export interface CategoryTaxonomy {
  groupId: string;
  updatedAt: number;
  model: string;
  /** Сколько книг было в выборках, по которым он собран. */
  sampled: number;
  categories: TaxonomyCategory[];
}

type TaxonomyFile = Record<string, CategoryTaxonomy>;

// Process-wide (see processSingleton): a save in one route must not leave
// another route's copy serving the old value.
const cache = processSingleton('categoryTaxonomy', () => ({ value: null as TaxonomyFile | null }));

function readFile(): TaxonomyFile {
  if (cache.value) return cache.value;
  try {
    const parsed = JSON.parse(fs.readFileSync(TAXONOMY_PATH, 'utf-8')) as unknown;
    cache.value = parsed && typeof parsed === 'object' ? parsed as TaxonomyFile : {};
  } catch {
    cache.value = {};
  }
  return cache.value;
}

export function getCategoryTaxonomy(groupId: string): CategoryTaxonomy | null {
  const saved = readFile()[groupId];
  if (!saved || !Array.isArray(saved.categories) || saved.categories.length === 0) return null;
  return saved;
}

export function saveCategoryTaxonomy(taxonomy: CategoryTaxonomy): CategoryTaxonomy {
  const file = { ...readFile(), [taxonomy.groupId]: taxonomy };
  fs.writeFileSync(TAXONOMY_PATH, JSON.stringify(file, null, 2), 'utf-8');
  cache.value = file;
  return taxonomy;
}

/** id категорий рубрикатора — ими ограничен и запрос к модели, и проверка ответа. */
export function taxonomyCategoryIds(taxonomy: CategoryTaxonomy): string[] {
  return taxonomy.categories.map(category => category.id);
}

/**
 * Ответ модели («technology», «Технологии», «  Технологии.») — в id категории
 * рубрикатора, либо null, если такой категории в нём нет.
 */
export function matchTaxonomyCategory(taxonomy: CategoryTaxonomy, answer: unknown): string | null {
  if (typeof answer !== 'string') return null;
  const normalized = normalizeName(answer);
  if (!normalized) return null;
  for (const category of taxonomy.categories) {
    if (category.id === answer.trim()) return category.id;
    if (normalizeName(category.id) === normalized) return category.id;
    if (normalizeName(category.name) === normalized) return category.id;
  }
  return null;
}

export interface BuildTaxonomyOptions {
  /** Черновых выборок; каждая — отдельный запрос к модели. */
  rounds?: number;
  /** Книг в одной выборке. */
  sampleSize?: number;
}

/**
 * Собирает рубрикатор по библиотеке и заводит недостающие категории в каталоге,
 * чтобы у каждой был тот же id, что у категорий, выбираемых руками в форме
 * книги, — иначе фильтр в списке книг не нашёл бы разложенное.
 */
export async function buildCategoryTaxonomy(groupId: string, options: BuildTaxonomyOptions = {}): Promise<CategoryTaxonomy> {
  const config = getLlmProviderConfig();
  if (!config) throw new Error(MISSING_LLM_KEY_MESSAGE);

  const rounds = Math.max(1, Math.min(MAX_TAXONOMY_ROUNDS, options.rounds ?? DEFAULT_DRAFT_ROUNDS));
  const sampleSize = Math.max(MIN_TAXONOMY_SAMPLE_SIZE, Math.min(MAX_TAXONOMY_SAMPLE_SIZE, options.sampleSize ?? DRAFT_SAMPLE_SIZE));

  const prompts = loadPromptSettings();
  const drafts: ProposedCategory[][] = [];
  let sampled = 0;

  for (let round = 0; round < rounds; round++) {
    const sample = await sampleBookTitles(groupId, sampleSize);
    if (sample.length === 0) break;
    sampled += sample.length;
    const draft = await askForCategories(
      prompts.categoryTaxonomy.system,
      fillTemplate(prompts.categoryTaxonomy.user, {
        min: String(MIN_CATEGORIES),
        max: String(MAX_CATEGORIES),
        books: sample.join('\n'),
      }),
    );
    if (draft.length > 0) drafts.push(draft);
    logger.info('Taxonomy draft', { groupId, round: round + 1, books: sample.length, categories: draft.length });
  }

  if (drafts.length === 0) throw new Error('Модель не вернула ни одной категории');

  const merged = drafts.length === 1 && drafts[0] !== undefined
    ? drafts[0]
    : await askForCategories(
      prompts.categoryTaxonomyMerge.system,
      fillTemplate(prompts.categoryTaxonomyMerge.user, {
        min: String(MIN_CATEGORIES),
        max: String(MAX_CATEGORIES),
        existing: knownCategoryNames().join(', '),
        drafts: drafts.map((draft, index) => `Черновик ${index + 1}:\n${renderDraft(draft)}`).join('\n\n'),
      }),
    );

  const proposed = dedupeProposals(merged).slice(0, MAX_CATEGORIES);
  if (proposed.length === 0) throw new Error('Сводный рубрикатор оказался пустым');

  // Каждая категория заводится в том же каталоге, что и созданные вручную:
  // совпадение по названию переиспользует существующую, остальным выдаётся
  // slug — он и станет значением `category` у книги.
  const categories: TaxonomyCategory[] = [];
  const seen = new Set<string>();
  for (const item of proposed) {
    const { category } = addCustomCategory({ name: item.name, icon: item.icon });
    if (seen.has(category.id)) continue;
    seen.add(category.id);
    categories.push({ id: category.id, name: category.name, description: item.description });
  }

  // Свалка для книг, не подошедших ни к одной категории: без неё модель
  // начинает пристраивать их к случайной рубрике.
  if (!seen.has(FALLBACK_CATEGORY_ID)) {
    const fallback = CATEGORIES.find(category => category.id === FALLBACK_CATEGORY_ID);
    categories.push({
      id: FALLBACK_CATEGORY_ID,
      name: fallback?.name ?? 'Other',
      description: 'Книги, которые не относятся ни к одной из категорий выше',
    });
  }

  logger.info('Taxonomy built', { groupId, categories: categories.length, sampled, drafts: drafts.length });
  return saveCategoryTaxonomy({
    groupId,
    updatedAt: Date.now(),
    model: config.model,
    sampled,
    categories,
  });
}

interface ProposedCategory {
  name: string;
  description: string;
  icon: string;
}

async function askForCategories(system: string, user: string): Promise<ProposedCategory[]> {
  const config = getLlmProviderConfig();
  if (!config) throw new Error(MISSING_LLM_KEY_MESSAGE);

  // A deadline rather than a timer cleared on the headers: it also covers the
  // body, which is read below.
  const response = await requestChatCompletion({
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0.2,
    responseFormat: { type: 'json_object' },
    timeoutMs: LLM_TIMEOUT_MS,
  }, config);

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`${config.label} error ${response.status}: ${text.slice(0, 200)}`);
  }

  const content = extractChatCompletionContent(await response.json());
  if (!content) return [];
  const parsed = parseLlmJsonObject(content, config.label);
  const raw = parsed['categories'];
  if (!Array.isArray(raw)) return [];

  const result: ProposedCategory[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const name = cleanName(record['name']);
    if (!name) continue;
    result.push({
      name,
      description: cleanText(record['description'], MAX_DESCRIPTION_LENGTH),
      icon: cleanText(record['icon'], 8),
    });
  }
  return result;
}

/**
 * Случайная выборка книг. Именно случайная, а не первые N: рубрикатор по
 * началу списка получился бы рубрикатором одной папки.
 */
async function sampleBookTitles(groupId: string, limit: number): Promise<string[]> {
  await ensureBookStore();
  const rows = await query<{ filename: string; author: string | null; tags_json: string | null }>(`
    SELECT filename, author, tags_json
    FROM book_documents
    WHERE group_id = $1 AND deleted_at IS NULL
    ORDER BY random()
    LIMIT $2
  `, [groupId, limit]);

  return rows.map(row => {
    const parts = [row.filename];
    if (row.author) parts.push(row.author);
    const tags = parseTagList(row.tags_json);
    if (tags.length > 0) parts.push(tags.join(', '));
    return parts.join(' | ').slice(0, 300);
  });
}

/** Названия категорий, уже существующих в каталоге — встроенных и своих. */
function knownCategoryNames(): string[] {
  const builtIn = CATEGORIES
    .filter(category => !['all', 'uncategorized'].includes(category.id))
    .map(category => category.name);
  return [...builtIn, ...loadCustomCategories().map(category => category.name)];
}

function renderDraft(draft: ProposedCategory[]): string {
  return draft.map(item => (item.description ? `- ${item.name} — ${item.description}` : `- ${item.name}`)).join('\n');
}

function dedupeProposals(proposals: ProposedCategory[]): ProposedCategory[] {
  const seen = new Set<string>();
  const result: ProposedCategory[] = [];
  for (const item of proposals) {
    const key = normalizeName(item.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function fillTemplate(template: string, values: Record<string, string>): string {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.split(`{{${key}}}`).join(value),
    template,
  );
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  // Слэш и кавычки ломают и slug, и фильтр по категории.
  return value.replace(/["'`«»/\\]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
}

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function parseTagList(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) return parsed.map(tag => String(tag || '').trim()).filter(Boolean).slice(0, 8);
  } catch {}
  return [];
}
