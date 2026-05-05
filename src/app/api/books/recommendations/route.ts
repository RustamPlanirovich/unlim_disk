import { NextResponse } from 'next/server';
import { getActiveGroupId } from '@/lib/groups/storage';
import { getItemById } from '@/lib/diskIndex/db';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES } from '@/lib/books/types';
import { findRecommendationCandidates } from '@/lib/books/searchService';
import {
  loadBookRecommendations,
  saveBookRecommendation,
  type SavedBookRecommendation,
  type SavedRecommendedBook,
  type SavedRetrievalDiagnostics,
  type SavedStudyPlan,
} from '@/lib/books/recommendationStorage';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-recommendations');
const MAX_RECOMMENDATION_CANDIDATES = 80;

interface BookForAi {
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

function isBook(item: any): boolean {
  if (item.type !== 'file') return false;
  if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return true;
  const ext = String(item.filename || '').split('.').pop()?.toLowerCase();
  return Boolean(ext && BOOK_EXTENSIONS.includes(ext));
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
  if (start === -1 || end === -1 || end <= start) throw new Error('DeepSeek returned no JSON');
  return JSON.parse(candidate.slice(start, end + 1));
}

function cleanString(value: unknown, maxLength = 4000): string {
  if (typeof value === 'string') return value.trim().slice(0, maxLength);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function cleanStringArray(value: unknown, limit: number, maxLength = 900): string[] {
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

async function loadBooksForAi(groupId: string, topic: string): Promise<BooksForAiShortlist> {
  const result = await findRecommendationCandidates(topic, {
    groupId,
    limit: MAX_RECOMMENDATION_CANDIDATES,
    candidateLimit: 500,
  });
  const books = result.results
    .map(toBookForAi)
    .filter(book => Number.isFinite(book.id) && book.filename);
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

function loadBookForAiById(groupId: string, bookId: number): BookForAi | null {
  const item = getItemById(groupId, bookId);
  if (!item || !isBook(item)) return null;
  const book = toBookForAi(item);
  if (!Number.isFinite(book.id) || !book.filename) return null;
  return book;
}

function loadBooksForAiByIds(groupId: string, bookIds: Iterable<number>): BookForAi[] {
  const seen = new Set<number>();
  const books: BookForAi[] = [];
  for (const bookId of bookIds) {
    if (!Number.isFinite(bookId) || seen.has(bookId)) continue;
    seen.add(bookId);
    const book = loadBookForAiById(groupId, bookId);
    if (book) books.push(book);
  }
  return books;
}

async function callDeepSeek(messages: Array<{ role: 'system' | 'user'; content: string }>, temperature = 0.25) {
  const apiKey = process.env['DEEPSEEK_API_KEY'];
  if (!apiKey) {
    return { error: NextResponse.json({ error: 'DEEPSEEK_API_KEY is not configured' }, { status: 400 }) };
  }

  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: process.env['DEEPSEEK_MODEL'] || 'deepseek-chat',
      temperature,
      response_format: { type: 'json_object' },
      messages,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    return { error: NextResponse.json({ error: `DeepSeek request failed: ${response.status}`, details: body.slice(0, 500) }, { status: 502 }) };
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    return { error: NextResponse.json({ error: 'DeepSeek returned an empty response' }, { status: 502 }) };
  }

  return { parsed: parseJsonObject(content) };
}

function normalizeRecommendedBooks(value: unknown, knownIds: Set<number>): SavedRecommendedBook[] {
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

  return result.sort((a, b) => a.priority - b.priority).slice(0, 24);
}

function mergeRecommendedBooks(base: SavedRecommendedBook[], additions: SavedRecommendedBook[]): SavedRecommendedBook[] {
  const byId = new Map<number, SavedRecommendedBook>();
  for (const item of base) byId.set(item.bookId, item);
  for (const item of additions) byId.set(item.bookId, { ...byId.get(item.bookId), ...item });
  return Array.from(byId.values()).sort((a, b) => a.priority - b.priority);
}

async function buildRecommendation(groupId: string, topic: string) {
  const shortlist = await loadBooksForAi(groupId, topic);
  const books = shortlist.books;
  const knownIds = new Set(books.map(book => book.id));
  const response = await callDeepSeek([
    {
      role: 'system',
      content: [
        'You are a rigorous learning curator. Use only the provided shortlisted book metadata.',
        'Return JSON with keys: title, pitch, answer, mustHaveRationale, books, learningPath, practiceTasks, selfCheck, reasons.',
        'books is an array of objects: bookId, priority, section, why, useFor, checkYourself, keyQuestions.',
        'Write in Russian. Explain why each selected book is needed and how to use it. Do not invent book ids.',
      ].join(' '),
    },
    {
      role: 'user',
      content: JSON.stringify({
        topic: topic.trim(),
        totalBookCount: shortlist.indexedBookCount,
        candidateCount: books.length,
        retrieval: {
          keywordQuery: topic.trim(),
          semanticEnabled: books.some(book => book.matchReason.includes('semantic')),
          retrievedCandidateCount: shortlist.candidateCount,
        },
        books,
      }),
    },
  ], 0.25);
  if (response.error) return response;

  const generated = response.parsed || {};
  const recommendedBooks = normalizeRecommendedBooks(generated['books'], knownIds);
  const fallbackIds = Array.isArray(generated['bookIds'])
    ? generated['bookIds'].map(Number).filter((id: number) => Number.isFinite(id) && knownIds.has(id))
    : [];

  const fallbackBooks: SavedRecommendedBook[] = fallbackIds.map((bookId: number, index: number) => ({
    bookId,
    priority: index + 1,
    keyQuestions: [],
  }));

  return {
    generated,
    recommendedBooks: recommendedBooks.length ? recommendedBooks : fallbackBooks,
    sourceBookCount: shortlist.indexedBookCount,
    retrievalDiagnostics: shortlist.diagnostics,
  };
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

async function buildStudyPlan(groupId: string, recommendation: SavedBookRecommendation) {
  const selectedIds = new Set(recommendation.books.length ? recommendation.books.map(book => book.bookId) : recommendation.bookIds);
  const selectedBooks = loadBooksForAiByIds(groupId, selectedIds);
  const response = await callDeepSeek([
    {
      role: 'system',
      content: [
        'Create a practical study plan from selected books only. Return JSON with keys title, duration, phases, rules, checkpoints.',
        'Each phase must include title, duration, bookIds, goal, tasks, selfCheck. Write in Russian.',
        'Explain how to study, in what order, and how the learner should test themselves.',
      ].join(' '),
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
  if (response.error) return response;
  return { studyPlan: normalizeStudyPlan(response.parsed || {}, selectedIds) };
}

async function reviewUserBook(groupId: string, recommendation: SavedBookRecommendation, target: BookForAi) {
  const bookId = target.id;
  const selectedIds = new Set(recommendation.books.map(book => book.bookId));
  const selectedBooks = loadBooksForAiByIds(groupId, selectedIds);

  const response = await callDeepSeek([
    {
      role: 'system',
      content: [
        'Decide whether a user-added book belongs in the must-have list for the topic.',
        'Return JSON: approved boolean, reason string, why string, useFor string, checkYourself string, keyQuestions array.',
        'Approve only if the book materially improves the learning path. Write in Russian.',
      ].join(' '),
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
  if (response.error) return response;

  const parsed = response.parsed || {};
  const approved = Boolean(parsed['approved']);
  const reviewedBook: SavedRecommendedBook = {
    bookId,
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
  return { reviewedBook };
}

export async function GET() {
  try {
    const groupId = getActiveGroupId();
    return NextResponse.json({ recommendations: loadBookRecommendations(groupId) });
  } catch (error) {
    logger.error('Recommendation list error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as { topic?: string; id?: string; action?: string; bookId?: number };
    const groupId = getActiveGroupId();

    if (body.action === 'study-plan') {
      if (!body.id) return NextResponse.json({ error: 'id required' }, { status: 400 });
      const recommendation = loadBookRecommendations(groupId).find(item => item.id === body.id);
      if (!recommendation) return NextResponse.json({ error: 'Recommendation not found' }, { status: 404 });
      const result = await buildStudyPlan(groupId, recommendation);
      if ('error' in result) return result.error;
      const saved = saveBookRecommendation(groupId, { ...recommendation, studyPlan: result.studyPlan, updatedAt: Date.now() });
      return NextResponse.json(saved);
    }

    if (body.action === 'review-book') {
      if (!body.id || !Number.isInteger(body.bookId)) return NextResponse.json({ error: 'id and bookId required' }, { status: 400 });
      const recommendation = loadBookRecommendations(groupId).find(item => item.id === body.id);
      if (!recommendation) return NextResponse.json({ error: 'Recommendation not found' }, { status: 404 });
      const target = loadBookForAiById(groupId, Number(body.bookId));
      if (!target) return NextResponse.json({ error: 'Book not found' }, { status: 404 });
      const pendingBook: SavedRecommendedBook = {
        bookId: Number(body.bookId),
        priority: recommendation.books.length + 1,
        userAdded: true,
        aiStatus: 'pending',
        aiReason: 'AI анализирует, стоит ли добавлять книгу в обязательный список.',
        keyQuestions: [],
      };
      const pendingRecommendation = saveBookRecommendation(groupId, {
        ...recommendation,
        books: mergeRecommendedBooks(recommendation.books, [pendingBook]),
        bookIds: mergeRecommendedBooks(recommendation.books, [pendingBook]).map(book => book.bookId),
        updatedAt: Date.now(),
      });
      const result = await reviewUserBook(groupId, pendingRecommendation, target);
      if ('error' in result) return result.error;
      const nextBooks = result.reviewedBook.aiStatus === 'approved'
        ? mergeRecommendedBooks(pendingRecommendation.books, [result.reviewedBook])
        : pendingRecommendation.books.map(book => book.bookId === body.bookId ? result.reviewedBook : book);
      const saved = saveBookRecommendation(groupId, {
        ...pendingRecommendation,
        books: nextBooks,
        bookIds: nextBooks.map(book => book.bookId),
        updatedAt: Date.now(),
      });
      return NextResponse.json(saved);
    }

    if (!body.topic || body.topic.trim().length < 2) {
      return NextResponse.json({ error: 'topic required' }, { status: 400 });
    }

    const result = await buildRecommendation(groupId, body.topic);
    if ('error' in result) return result.error;

    const now = Date.now();
    const previous = body.id ? loadBookRecommendations(groupId).find(item => item.id === body.id) : undefined;
    const generated = result.generated || {};
    const books: SavedRecommendedBook[] = result.recommendedBooks || [];
    const nextRecommendation: SavedBookRecommendation = {
      id: body.id || `${now}-${Math.random().toString(36).slice(2, 8)}`,
      groupId,
      topic: body.topic.trim(),
      title: cleanString(generated['title'], 180) || 'Подборка книг',
      pitch: cleanString(generated['pitch'], 900),
      answer: cleanString(generated['answer'], 4000),
      mustHaveRationale: cleanString(generated['mustHaveRationale'], 1600),
      bookIds: books.map(book => book.bookId),
      books,
      reasons: cleanStringArray(generated['reasons'], 12, 700),
      learningPath: cleanStringArray(generated['learningPath'], 12, 700),
      practiceTasks: cleanStringArray(generated['practiceTasks'], 12, 700),
      selfCheck: cleanStringArray(generated['selfCheck'], 12, 700),
      createdAt: previous?.createdAt || now,
      updatedAt: now,
      sourceBookCount: result.sourceBookCount || 0,
      retrievalDiagnostics: result.retrievalDiagnostics,
    };

    const saved = saveBookRecommendation(groupId, nextRecommendation);
    return NextResponse.json(saved);
  } catch (error) {
    logger.error('Recommendation error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
