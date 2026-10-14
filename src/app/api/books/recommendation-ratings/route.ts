import { NextResponse, type NextRequest } from 'next/server';
import { resolveGroupId } from '@/lib/groups/storage';
import {
  deleteRecommendationRating,
  getRecommendationRating,
  getRecommendationRatingsSummary,
  listRecommendationRatings,
  setRecommendationRating,
  type RecommendationRating,
} from '@/lib/books/searchDb';
import { createLogger } from '@/lib/logger';
import { requireAdmin } from '@/lib/auth/access';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-recommendation-ratings');

const VALID_VERDICTS: ReadonlyArray<RecommendationRating['verdict']> = ['helpful', 'partial', 'not_helpful'];

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { searchParams } = new URL(req.url);
    const groupId = resolveGroupId(searchParams.get('groupId'));
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    const idsParam = searchParams.get('ids');
    if (idsParam) {
      const ids = idsParam.split(',').map(value => value.trim()).filter(Boolean);
      const ratings = listRecommendationRatings(groupId, ids);
      return NextResponse.json({ ratings, summary: getRecommendationRatingsSummary(groupId) });
    }
    const id = searchParams.get('id');
    if (id) {
      return NextResponse.json({ rating: getRecommendationRating(id), summary: getRecommendationRatingsSummary(groupId) });
    }
    return NextResponse.json({ ratings: listRecommendationRatings(groupId), summary: getRecommendationRatingsSummary(groupId) });
  } catch (error) {
    logger.error('Recommendation ratings GET error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const groupId = resolveGroupId(new URL(req.url).searchParams.get('groupId'));
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    const body = await req.json().catch(() => ({})) as {
      recommendationId?: unknown;
      topic?: unknown;
      verdict?: unknown;
      score?: unknown;
      notes?: unknown;
    };
    const recommendationId = typeof body.recommendationId === 'string' ? body.recommendationId.trim() : '';
    if (!recommendationId) return NextResponse.json({ error: 'recommendationId is required' }, { status: 400 });
    const verdict = typeof body.verdict === 'string' && (VALID_VERDICTS as readonly string[]).includes(body.verdict)
      ? body.verdict as RecommendationRating['verdict']
      : null;
    if (!verdict) return NextResponse.json({ error: 'verdict must be helpful|partial|not_helpful' }, { status: 400 });

    const input: Parameters<typeof setRecommendationRating>[0] = {
      recommendationId,
      groupId,
      topic: typeof body.topic === 'string' ? body.topic : '',
      verdict,
    };
    if (body.score === null) input.score = null;
    else if (typeof body.score === 'number' && Number.isFinite(body.score)) input.score = body.score;
    if (typeof body.notes === 'string') input.notes = body.notes;

    const rating = setRecommendationRating(input);
    return NextResponse.json({ rating, summary: getRecommendationRatingsSummary(groupId) });
  } catch (error) {
    logger.error('Recommendation ratings POST error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { searchParams } = new URL(req.url);
    const groupId = resolveGroupId(searchParams.get('groupId'));
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
    const removed = deleteRecommendationRating(id);
    return NextResponse.json({ removed, summary: getRecommendationRatingsSummary(groupId) });
  } catch (error) {
    logger.error('Recommendation ratings DELETE error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
