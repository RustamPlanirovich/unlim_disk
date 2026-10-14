import { NextResponse, type NextRequest } from 'next/server';
import { resolveGroupId } from '@/lib/groups/storage';
import {
  loadBookRecommendations,
  saveBookRecommendation,
  type SavedRecommendedBook,
} from '@/lib/books/recommendationStorage';
import {
  attachStudyPlan,
  generateRecommendation,
  loadBookForAiById,
  mergeRecommendedBooks,
  RecommendationError,
  reviewUserBook,
} from '@/lib/books/recommendationService';
import { createLogger } from '@/lib/logger';
import { requireAdmin } from '@/lib/auth/access';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-recommendations');

/**
 * Admin-side collections: generating, refreshing, study plans and reviewing a
 * manually added book. The generation itself lives in books/recommendationService,
 * because /api/books/collections runs the very same pipeline for plain users.
 */

function errorResponse(error: unknown, context: string) {
  if (error instanceof RecommendationError) {
    const body: Record<string, string> = { error: error.message };
    if (error.details) body['details'] = error.details;
    return NextResponse.json(body, { status: error.status });
  }
  logger.error(context, { message: error instanceof Error ? error.message : String(error) });
  return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
}

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    // Collections are stored per disk, so the caller says which disk it is
    // looking at; no ?groupId still means the active one.
    const groupId = resolveGroupId(new URL(req.url).searchParams.get('groupId'));
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    return NextResponse.json({ recommendations: loadBookRecommendations(groupId) });
  } catch (error) {
    return errorResponse(error, 'Recommendation list error');
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json() as { topic?: string; id?: string; action?: string; bookId?: number; bookCount?: number };
    const groupId = resolveGroupId(new URL(req.url).searchParams.get('groupId'));
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });

    if (body.action === 'study-plan') {
      if (!body.id) return NextResponse.json({ error: 'id required' }, { status: 400 });
      const recommendation = loadBookRecommendations(groupId).find(item => item.id === body.id);
      if (!recommendation) return NextResponse.json({ error: 'Recommendation not found' }, { status: 404 });
      return NextResponse.json(await attachStudyPlan(groupId, recommendation));
    }

    if (body.action === 'review-book') {
      if (!body.id || !Number.isInteger(body.bookId)) return NextResponse.json({ error: 'id and bookId required' }, { status: 400 });
      const recommendation = loadBookRecommendations(groupId).find(item => item.id === body.id);
      if (!recommendation) return NextResponse.json({ error: 'Recommendation not found' }, { status: 404 });
      const target = await loadBookForAiById(groupId, Number(body.bookId));
      if (!target) return NextResponse.json({ error: 'Book not found' }, { status: 404 });

      const pendingBook: SavedRecommendedBook = {
        bookId: Number(body.bookId),
        priority: recommendation.books.length + 1,
        userAdded: true,
        aiStatus: 'pending',
        aiReason: 'AI анализирует, стоит ли добавлять книгу в обязательный список.',
        keyQuestions: [],
      };
      const pendingBooks = mergeRecommendedBooks(recommendation.books, [pendingBook]);
      const pendingRecommendation = saveBookRecommendation(groupId, {
        ...recommendation,
        books: pendingBooks,
        bookIds: pendingBooks.map(book => book.bookId),
        updatedAt: Date.now(),
      });

      const reviewedBook = await reviewUserBook(groupId, pendingRecommendation, target);
      const nextBooks = reviewedBook.aiStatus === 'approved'
        ? mergeRecommendedBooks(pendingRecommendation.books, [reviewedBook])
        : pendingRecommendation.books.map(book => book.bookId === body.bookId ? reviewedBook : book);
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

    const saved = await generateRecommendation(groupId, body.topic, {
      ...(body.id ? { id: body.id } : {}),
      ...(body.bookCount === undefined ? {} : { bookCount: body.bookCount }),
      visibility: 'shared',
    });
    return NextResponse.json(saved);
  } catch (error) {
    return errorResponse(error, 'Recommendation error');
  }
}
