import { NextResponse, type NextRequest } from 'next/server';
import { browsableDisksFor, getAccessProfile, requireAdmin } from '@/lib/auth/access';
import { resolveGroupId } from '@/lib/groups/storage';
import { searchBooks, type BookSearchFilters } from '@/lib/books/searchService';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-search');

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  const url = new URL(req.url);
  const input: SearchHandlerInput = {
    query: url.searchParams.get('q') || '',
    filters: parseFilters(url),
  };
  const requestedGroupId = url.searchParams.get('groupId');
  if (requestedGroupId) input.groupId = requestedGroupId;
  const limit = parseNumberParam(url.searchParams.get('limit'));
  const candidateLimit = parseNumberParam(url.searchParams.get('candidateLimit'));
  if (limit !== undefined) input.limit = limit;
  if (candidateLimit !== undefined) input.candidateLimit = candidateLimit;
  if (url.searchParams.get('sync') === '1') input.sync = true;
  return handleSearch(req, input);
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json() as {
      query?: string;
      limit?: number;
      candidateLimit?: number;
      filters?: BookSearchFilters;
      sync?: boolean;
      groupId?: string;
    };
    const input: SearchHandlerInput = {
      query: body.query || '',
    };
    const requestedGroupId = new URL(req.url).searchParams.get('groupId') || body.groupId;
    if (requestedGroupId) input.groupId = requestedGroupId;
    if (body.limit !== undefined) input.limit = body.limit;
    if (body.candidateLimit !== undefined) input.candidateLimit = body.candidateLimit;
    if (body.filters !== undefined) input.filters = body.filters;
    if (body.sync === true) input.sync = true;
    return handleSearch(req, input);
  } catch (error) {
    logger.error('Books search payload error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
}

interface SearchHandlerInput {
  query: string;
  groupId?: string;
  limit?: number;
  candidateLimit?: number;
  filters?: BookSearchFilters;
  sync?: boolean;
}

/** Every distinct query is a paid embedding call; nothing real is this long. */
const MAX_QUERY_LENGTH = 500;

async function handleSearch(req: NextRequest, input: SearchHandlerInput) {
  if (input.query.length > MAX_QUERY_LENGTH) {
    return NextResponse.json({ error: `Query is longer than ${MAX_QUERY_LENGTH} characters` }, { status: 400 });
  }
  try {
    // Searching a named disk is allowed only for a caller that may browse it:
    // this endpoint is open to any signed-in user, so the disk grant has to be
    // checked here and not only in the analytics screen that asks for it.
    let groupId: string | null;
    if (input.groupId) {
      const profile = await getAccessProfile(req);
      if (!profile) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
      if (!browsableDisksFor(profile).some(disk => disk.id === input.groupId)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      groupId = input.groupId;
    } else {
      groupId = resolveGroupId(null);
    }
    if (!groupId) return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    const query = {
      query: input.query,
      groupId,
    };
    const result = await searchBooks({
      ...query,
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.candidateLimit !== undefined ? { candidateLimit: input.candidateLimit } : {}),
      ...(input.filters !== undefined ? { filters: input.filters } : {}),
      ...(input.sync === true ? { sync: true } : {}),
    });
    return NextResponse.json(result);
  } catch (error) {
    logger.error('Books search error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}

function parseNumberParam(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseFilters(url: URL): BookSearchFilters {
  const filters: BookSearchFilters = {};
  const author = url.searchParams.get('author');
  const category = url.searchParams.get('category');
  const language = url.searchParams.get('language');
  const yearFrom = parseNumberParam(url.searchParams.get('yearFrom'));
  const yearTo = parseNumberParam(url.searchParams.get('yearTo'));
  if (author) filters.author = author;
  if (category) filters.category = category;
  if (language) filters.language = language;
  if (yearFrom !== undefined) filters.yearFrom = yearFrom;
  if (yearTo !== undefined) filters.yearTo = yearTo;
  if (url.searchParams.get('onlyWithDescription') === '1') filters.onlyWithDescription = true;
  if (url.searchParams.get('onlyWithEmbeddings') === '1') filters.onlyWithEmbeddings = true;
  if (url.searchParams.get('excludeRead') === '1') filters.excludeRead = true;
  if (url.searchParams.get('collapseEditions') === '1') filters.collapseEditions = true;
  return filters;
}
