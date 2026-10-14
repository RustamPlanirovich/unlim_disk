import { getItemById, listBooksByIds } from '@/lib/diskIndex/db';
import type { DiskIndexItem } from '@/lib/diskIndex/types';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES } from '@/lib/books/types';
import { findRecommendationCandidates } from '@/lib/books/searchService';
import { loadPromptSettings } from '@/lib/books/promptSettings';
import {
  extractChatCompletionContent, getLlmProviderConfig, MISSING_LLM_KEY_MESSAGE, parseLlmJsonObject, requestChatCompletion,
} from '@/lib/books/llmProvider';
import { ProviderTimeoutError } from '@/lib/books/providerFetch';
import {
  loadBookRecommendations,
  saveBookRecommendation,
  type SavedBookRecommendation,
  type SavedRecommendedBook,
  type SavedRetrievalDiagnostics,
  type SavedStudyPlan,
} from '@/lib/books/recommendationStorage';
import {
  DEFAULT_COLLECTION_BOOK_COUNT,
  normalizeCollectionBookCount,
} from '@/lib/books/collectionLimits';

/**
 * The LLM side of collections, shared by the admin analytics endpoint and by
 * the user-facing collections endpoint. Both build the same thing; only the
 * quota, the owner and the visibility of the result differ, so the generation
 * itself lives here instead of being duplicated per role.
 */

/** Base shortlist size; a bigger collection needs a proportionally bigger pool. */
const MIN_RECOMMENDATION_CANDIDATES = 80;
const CANDIDATES_PER_REQUESTED_BOOK = 6;
/**
 * How much wider to search when the reader's ACL is applied afterwards and will
 * throw part of the results away. Capped by what one search returns at most.
 */
const RESTRICTED_READER_OVERFETCH = 2;
const MAX_SEARCH_RESULTS = 200;

/** Carries the HTTP status a route should answer with, so routes stay thin. */
export class RecommendationError extends Error {
  readonly status: number;
  readonly details?: string;

  constructor(message: string, status = 500, details?: string) {
    super(message);
    this.name = 'RecommendationError';
    this.status = status;
    if (details) this.details = details;
  }
}

export interface BookForAi {
  id: number;
  filename: string;
  title: string;
  author: string;
  year: string;
  path: string;
  description: string;
  tags: string[];
  searchScore: number;
  matchReason: string[];
}

export interface GenerateRecommendationOptions {
  /** Existing collection to overwrite; keeps its id, author and creation date. */
  id?: string;
  bookCount?: number;
  createdBy?: string;
  visibility?: 'shared' | 'private';
  /**
   * Restricts the shortlist to books this predicate accepts — the caller's
   * file ACL. Applied *before* the model sees anything: the model writes
   * free text (pitch, reasons, the answer) around whatever it was shown, so a
   * restricted title in the prompt could come back in a sentence no later
   * per-book filter would catch.
   */
  canRead?: (item: DiskIndexItem) => boolean;
  /**
   * Runs once there is a shortlist to send, right before the paid call;
   * throwing cancels the generation. A metered caller reserves its quota slot
   * here, so a request that never reaches the model costs nothing and one that
   * does is counted however it ends.
   */
  beforeLlmCall?: () => void;
}

function isBook(item: any): boolean {
  if (!item || item.type !== 'file') return false;
  if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return true;
  const ext = String(item.filename || '').split('.').pop()?.toLowerCase();
  return Boolean(ext && BOOK_EXTENSIONS.includes(ext));
}

export function cleanString(value: unknown, maxLength = 4000): string {
  if (typeof value === 'string') return value.trim().slice(0, maxLength);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function cleanStringArray(value: unknown, limit: number, maxLength = 900): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    const text = cleanString(item, maxLength);
    if (text) result.push(text);
    if (result.length >= limit) break;
  }
  return result;
}

function toBookForAi(item: any): BookForAi {
  return {
    id: Number(item.id),
    filename: String(item.filename || ''),
    title: cleanString(item.title, 240) || String(item.filename || '').replace(/\.[^.]+$/, ''),
    author: cleanString(item.author, 160),
    year: cleanString(item.year, 40),
    path: cleanString(item.path, 240),
    description: cleanString(item.description, 900),
    tags: Array.isArray(item.tags) ? item.tags.map((tag: unknown) => cleanString(tag, 64)).filter(Boolean).slice(0, 12) : [],
    searchScore: Number(item.combinedScore) || 0,
    matchReason: cleanStringArray(item.matchReason, 8, 60),
  };
}

interface BooksForAiShortlist {
  books: BookForAi[];
  indexedBookCount: number;
  candidateCount: number;
  diagnostics: SavedRetrievalDiagnostics;
}

async function loadBooksForAi(
  groupId: string,
  topic: string,
  bookCount: number,
  canRead?: (item: DiskIndexItem) => boolean,
): Promise<BooksForAiShortlist> {
  const limit = Math.max(MIN_RECOMMENDATION_CANDIDATES, bookCount * CANDIDATES_PER_REQUESTED_BOOK);
  const searchLimit = canRead ? Math.min(MAX_SEARCH_RESULTS, limit * RESTRICTED_READER_OVERFETCH) : limit;
  const result = await findRecommendationCandidates(topic, {
    groupId,
    limit: searchLimit,
    candidateLimit: Math.max(500, searchLimit * 4),
  });
  const found = result.results
    .map(toBookForAi)
    .filter(book => Number.isFinite(book.id) && book.filename);
  const books = canRead ? (await keepReadableBooks(groupId, found, canRead)).slice(0, limit) : found;
  return {
    books,
    indexedBookCount: result.indexedBookCount,
    candidateCount: result.candidateCount,
    diagnostics: {
      topic: topic.trim(),
      totalBookCount: result.indexedBookCount,
      retrievedCandidateCount: result.candidateCount,
      shortlistedBookCount: books.length,
      semanticEnabled: books.some(book => book.matchReason.includes('semantic')),
      generatedAt: Date.now(),
      topCandidates: books.slice(0, 20).map(book => ({
        bookId: book.id,
        filename: book.filename,
        searchScore: book.searchScore,
        matchReason: book.matchReason,
      })),
    },
  };
}

/**
 * The books a reader may open, in the order given.
 *
 * Resolved through the library index, because the search rows do not carry
 * what the ACL decides on (owner, the restrict flags). Personal files are left
 * out entirely: a collection is generated from the shared library.
 */
async function keepReadableBooks(
  groupId: string,
  books: BookForAi[],
  canRead: (item: DiskIndexItem) => boolean,
): Promise<BookForAi[]> {
  if (books.length === 0) return books;
  const items = await listBooksByIds(groupId, books.map(book => book.id));
  const readable = new Set(items.filter(item => canRead(item)).map(item => item.id));
  return books.filter(book => readable.has(book.id));
}

export async function loadBookForAiById(groupId: string, bookId: number): Promise<BookForAi | null> {
  const item = await getItemById(groupId, bookId);
  if (!item || !isBook(item)) return null;
  const book = toBookForAi(item);
  if (!Number.isFinite(book.id) || !book.filename) return null;
  return book;
}

async function loadBooksForAiByIds(groupId: string, bookIds: Iterable<number>): Promise<BookForAi[]> {
  const seen = new Set<number>();
  const books: BookForAi[] = [];
  for (const bookId of bookIds) {
    if (!Number.isFinite(bookId) || seen.has(bookId)) continue;
    seen.add(bookId);
    const book = await loadBookForAiById(groupId, bookId);
    if (book) books.push(book);
  }
  return books;
}

async function callLlm(
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  temperature = 0.25
): Promise<Record<string, unknown>> {
  const config = getLlmProviderConfig();
  if (!config) throw new RecommendationError(MISSING_LLM_KEY_MESSAGE, 400);

  let response: Response;
  try {
    response = await requestChatCompletion({
      messages,
      temperature,
      responseFormat: { type: 'json_object' },
    }, config);
  } catch (error) {
    // A route answers RecommendationError with its own status; anything else
    // would surface as a bare 500 with no hint that the model was just slow.
    if (error instanceof ProviderTimeoutError) throw new RecommendationError(error.message, 504);
    throw error;
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new RecommendationError(`${config.label} request failed: ${response.status}`, 502, body.slice(0, 500));
  }

  const content = extractChatCompletionContent(await response.json().catch(() => null));
  if (content === null) {
    throw new RecommendationError(`${config.label} returned an empty response`, 502);
  }

  try {
    return parseLlmJsonObject(content, config.label);
  } catch (error) {
    throw new RecommendationError(error instanceof Error ? error.message : `${config.label} returned no JSON`, 502);
  }
}

function normalizeRecommendedBooks(value: unknown, knownIds: Set<number>, bookCount: number): SavedRecommendedBook[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  const result: SavedRecommendedBook[] = [];

  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const bookId = Number(raw['bookId']);
    if (!Number.isFinite(bookId) || seen.has(bookId) || !knownIds.has(bookId)) continue;
    seen.add(bookId);

    const next: SavedRecommendedBook = {
      bookId,
      priority: Number(raw['priority']) || result.length + 1,
      keyQuestions: cleanStringArray(raw['keyQuestions'], 5, 220),
    };
    const section = cleanString(raw['section'], 120);
    const why = cleanString(raw['why'], 900);
    const useFor = cleanString(raw['useFor'], 700);
    const checkYourself = cleanString(raw['checkYourself'], 700);
    if (section) next.section = section;
    if (why) next.why = why;
    if (useFor) next.useFor = useFor;
    if (checkYourself) next.checkYourself = checkYourself;
    result.push(next);
  }

  // The prompt asks for `bookCount` books, but a model that returns more must
  // not quietly enlarge the collection past what was requested.
  return result.sort((a, b) => a.priority - b.priority).slice(0, bookCount);
}

export function mergeRecommendedBooks(base: SavedRecommendedBook[], additions: SavedRecommendedBook[]): SavedRecommendedBook[] {
  const byId = new Map<number, SavedRecommendedBook>();
  for (const item of base) byId.set(item.bookId, item);
  for (const item of additions) byId.set(item.bookId, { ...byId.get(item.bookId), ...item });
  return Array.from(byId.values()).sort((a, b) => a.priority - b.priority);
}

/**
 * Puts the requested size into the prompt. The system prompt is admin-editable,
 * so the placeholder may have been edited away — then the instruction is
 * appended instead of being silently lost.
 */
function applyBookCountToPrompt(systemPrompt: string, bookCount: number): string {
  if (systemPrompt.includes('{{bookCount}}')) {
    return systemPrompt.replaceAll('{{bookCount}}', String(bookCount));
  }
  return `${systemPrompt} Select up to ${bookCount} books: exactly ${bookCount} when the shortlist has enough relevant ones, fewer only if it does not.`;
}

/** Generates a collection for `topic` and stores it. */
export async function generateRecommendation(
  groupId: string,
  topic: string,
  options: GenerateRecommendationOptions = {}
): Promise<SavedBookRecommendation> {
  const trimmedTopic = topic.trim();
  if (trimmedTopic.length < 2) throw new RecommendationError('topic required', 400);

  const previous = options.id ? loadBookRecommendations(groupId).find(item => item.id === options.id) : undefined;
  const bookCount = normalizeCollectionBookCount(
    options.bookCount,
    previous?.requestedBookCount || DEFAULT_COLLECTION_BOOK_COUNT
  );

  // Checked before the shortlist and before any quota is reserved: without a
  // key nothing will be called, so nothing should be spent.
  if (!getLlmProviderConfig()) throw new RecommendationError(MISSING_LLM_KEY_MESSAGE, 400);

  const shortlist = await loadBooksForAi(groupId, trimmedTopic, bookCount, options.canRead);
  const books = shortlist.books;
  if (books.length === 0) {
    // An empty shortlist can only produce an empty collection; asking the
    // model for one is a paid call for nothing.
    throw new RecommendationError('По этой теме не нашлось подходящих книг. Попробуйте сформулировать иначе.', 422);
  }
  const knownIds = new Set(books.map(book => book.id));
  const prompts = loadPromptSettings();

  options.beforeLlmCall?.();
  const generated = await callLlm([
    {
      role: 'system',
      content: applyBookCountToPrompt(prompts.recommendation.system, bookCount),
    },
    {
      role: 'user',
      content: JSON.stringify({
        topic: trimmedTopic,
        requestedBookCount: bookCount,
        totalBookCount: shortlist.indexedBookCount,
        candidateCount: books.length,
        retrieval: {
          keywordQuery: trimmedTopic,
          semanticEnabled: books.some(book => book.matchReason.includes('semantic')),
          retrievedCandidateCount: shortlist.candidateCount,
        },
        books,
      }),
    },
  ], 0.25);

  const recommendedBooks = normalizeRecommendedBooks(generated['books'], knownIds, bookCount);
  const fallbackIds = Array.isArray(generated['bookIds'])
    ? generated['bookIds'].map(Number).filter((id: number) => Number.isFinite(id) && knownIds.has(id)).slice(0, bookCount)
    : [];
  const selectedBooks: SavedRecommendedBook[] = recommendedBooks.length
    ? recommendedBooks
    : fallbackIds.map((bookId: number, index: number) => ({ bookId, priority: index + 1, keyQuestions: [] }));

  const now = Date.now();
  const record: SavedBookRecommendation = {
    id: options.id || `${now}-${Math.random().toString(36).slice(2, 8)}`,
    groupId,
    topic: trimmedTopic,
    title: cleanString(generated['title'], 180) || 'Подборка книг',
    pitch: cleanString(generated['pitch'], 900),
    answer: cleanString(generated['answer'], 4000),
    mustHaveRationale: cleanString(generated['mustHaveRationale'], 1600),
    bookIds: selectedBooks.map(book => book.bookId),
    books: selectedBooks,
    reasons: cleanStringArray(generated['reasons'], 12, 700),
    learningPath: cleanStringArray(generated['learningPath'], 12, 700),
    practiceTasks: cleanStringArray(generated['practiceTasks'], 12, 700),
    selfCheck: cleanStringArray(generated['selfCheck'], 12, 700),
    createdAt: previous?.createdAt || now,
    updatedAt: now,
    sourceBookCount: shortlist.indexedBookCount,
    retrievalDiagnostics: shortlist.diagnostics,
    requestedBookCount: bookCount,
  };
  // A refresh must not change who owns the collection or who may see it.
  const createdBy = previous?.createdBy ?? options.createdBy;
  const visibility = previous?.visibility ?? options.visibility;
  if (createdBy) record.createdBy = createdBy;
  if (visibility) record.visibility = visibility;
  // The old study plan is deliberately dropped: it points at the previous book
  // list, and a regenerated collection may no longer contain those books.

  return saveBookRecommendation(groupId, record);
}

function normalizeStudyPlan(value: Record<string, any>, allowedIds: Set<number>): SavedStudyPlan {
  const phases = Array.isArray(value['phases']) ? value['phases'] : [];
  return {
    title: cleanString(value['title'], 180),
    duration: cleanString(value['duration'], 80),
    phases: phases.map((phase: unknown) => {
      const raw = (phase && typeof phase === 'object') ? phase as Record<string, unknown> : {};
      return {
        title: cleanString(raw['title'], 180) || 'Этап',
        duration: cleanString(raw['duration'], 80),
        bookIds: Array.isArray(raw['bookIds'])
          ? raw['bookIds'].map(Number).filter((id: number) => Number.isFinite(id) && allowedIds.has(id)).slice(0, 8)
          : [],
        goal: cleanString(raw['goal'], 600),
        tasks: cleanStringArray(raw['tasks'], 8, 500),
        selfCheck: cleanStringArray(raw['selfCheck'], 8, 500),
      };
    }).slice(0, 8),
    rules: cleanStringArray(value['rules'], 10, 600),
    checkpoints: cleanStringArray(value['checkpoints'], 10, 600),
  };
}

/** Builds a study plan for an existing collection and stores it. */
export async function attachStudyPlan(groupId: string, recommendation: SavedBookRecommendation): Promise<SavedBookRecommendation> {
  const selectedIds = new Set(recommendation.books.length ? recommendation.books.map(book => book.bookId) : recommendation.bookIds);
  const selectedBooks = await loadBooksForAiByIds(groupId, selectedIds);
  const prompts = loadPromptSettings();
  const parsed = await callLlm([
    {
      role: 'system',
      content: prompts.studyPlan.system,
    },
    {
      role: 'user',
      content: JSON.stringify({
        topic: recommendation.topic,
        recommendation: {
          title: recommendation.title,
          answer: recommendation.answer,
          books: recommendation.books,
        },
        selectedBooks,
      }),
    },
  ], 0.2);

  return saveBookRecommendation(groupId, {
    ...recommendation,
    studyPlan: normalizeStudyPlan(parsed, selectedIds),
    updatedAt: Date.now(),
  });
}

/** Asks the model whether a manually added book belongs in the collection. */
export async function reviewUserBook(
  groupId: string,
  recommendation: SavedBookRecommendation,
  target: BookForAi
): Promise<SavedRecommendedBook> {
  const selectedIds = new Set(recommendation.books.map(book => book.bookId));
  const selectedBooks = await loadBooksForAiByIds(groupId, selectedIds);
  const prompts = loadPromptSettings();

  const parsed = await callLlm([
    {
      role: 'system',
      content: prompts.reviewBook.system,
    },
    {
      role: 'user',
      content: JSON.stringify({
        topic: recommendation.topic,
        currentSelection: selectedBooks,
        candidate: target,
      }),
    },
  ], 0.15);

  const approved = Boolean(parsed['approved']);
  const reviewedBook: SavedRecommendedBook = {
    bookId: target.id,
    priority: recommendation.books.length + 1,
    userAdded: true,
    aiStatus: approved ? 'approved' : 'rejected',
    aiReason: cleanString(parsed['reason'], 700) || (approved ? 'AI считает книгу полезной для запроса.' : 'AI не считает книгу обязательной для этого запроса.'),
    keyQuestions: cleanStringArray(parsed['keyQuestions'], 5, 220),
  };
  const why = cleanString(parsed['why'], 900);
  const useFor = cleanString(parsed['useFor'], 700);
  const checkYourself = cleanString(parsed['checkYourself'], 700);
  if (why) reviewedBook.why = why;
  if (useFor) reviewedBook.useFor = useFor;
  if (checkYourself) reviewedBook.checkYourself = checkYourself;
  return reviewedBook;
}
