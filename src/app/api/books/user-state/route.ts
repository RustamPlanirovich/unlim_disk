import { NextResponse } from 'next/server';
import { getBookUserState, listBookUserStates, setBookUserState } from '@/lib/books/searchDb';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-user-state');

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const idsParam = searchParams.get('ids');
    if (idsParam) {
      const ids = idsParam.split(',').map(Number).filter(Number.isFinite);
      const states = listBookUserStates(ids);
      return NextResponse.json({ states });
    }
    const idParam = searchParams.get('id');
    if (idParam) {
      const id = Number(idParam);
      if (!Number.isFinite(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
      return NextResponse.json({ state: getBookUserState(id) });
    }
    return NextResponse.json({ error: 'Provide id or ids' }, { status: 400 });
  } catch (error) {
    logger.error('User state GET error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({})) as {
      bookId?: unknown;
      status?: unknown;
      rating?: unknown;
      notes?: unknown;
    };
    const bookId = Number(body.bookId);
    if (!Number.isFinite(bookId)) return NextResponse.json({ error: 'bookId is required' }, { status: 400 });

    const validStatuses = ['unread', 'reading', 'read', 'skipped'] as const;
    const update: Parameters<typeof setBookUserState>[0] = { bookId };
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
