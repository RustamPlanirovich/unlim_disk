import { NextResponse, type NextRequest } from 'next/server';
import { getBookUserState, listBookUserStates, setBookUserState } from '@/lib/books/searchDb';
import { isAdminRequest } from '@/lib/auth/access';
import { resolveGroupId } from '@/lib/groups/storage';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-user-state');

/**
 * Reading status, rating and notes, per book and per disk.
 *
 * Admin-only, and it was not: the route had no gate beyond middleware's "is
 * signed in", so any account could read and rewrite the notes on the analytics
 * screen. The state is one shared set for the installation rather than one per
 * person, which is exactly why a reader must not be able to write into it.
 *
 * The disk is part of the key. A book id is a Telegram message id, unique inside
 * a disk only, so without it marking one book read marked whatever book carries
 * the same id on every other disk.
 */
export async function GET(req: NextRequest) {
  try {
    if (!await isAdminRequest(req)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { searchParams } = new URL(req.url);
    const groupId = resolveGroupId(searchParams.get('groupId'));
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    const idsParam = searchParams.get('ids');
    if (idsParam) {
      const ids = idsParam.split(',').map(Number).filter(Number.isFinite);
      const states = listBookUserStates(groupId, ids);
      return NextResponse.json({ states });
    }
    const idParam = searchParams.get('id');
    if (idParam) {
      const id = Number(idParam);
      if (!Number.isFinite(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
      return NextResponse.json({ state: getBookUserState(groupId, id) });
    }
    return NextResponse.json({ error: 'Provide id or ids' }, { status: 400 });
  } catch (error) {
    logger.error('User state GET error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!await isAdminRequest(req)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const body = await req.json().catch(() => ({})) as {
      bookId?: unknown;
      groupId?: unknown;
      status?: unknown;
      rating?: unknown;
      notes?: unknown;
    };
    const bookId = Number(body.bookId);
    if (!Number.isFinite(bookId)) return NextResponse.json({ error: 'bookId is required' }, { status: 400 });
    const groupId = resolveGroupId(body.groupId);
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });

    const validStatuses = ['unread', 'reading', 'read', 'skipped'] as const;
    const update: Parameters<typeof setBookUserState>[0] = { groupId, bookId };
    if (typeof body.status === 'string' && (validStatuses as readonly string[]).includes(body.status)) {
      update.status = body.status as (typeof validStatuses)[number];
    }
    if (body.rating === null) update.rating = null;
    else if (typeof body.rating === 'number' && Number.isFinite(body.rating)) {
      update.rating = Math.max(1, Math.min(5, Math.round(body.rating)));
    }
    if (typeof body.notes === 'string') update.notes = body.notes.slice(0, 4000);

    const state = setBookUserState(update);
    return NextResponse.json({ state });
  } catch (error) {
    logger.error('User state POST error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
