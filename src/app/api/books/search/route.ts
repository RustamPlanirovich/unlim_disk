import { NextResponse } from 'next/server';
import { getActiveGroupId } from '@/lib/groups/storage';
import { searchBooks, type BookSearchFilters } from '@/lib/books/searchService';
import { createLogger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const logger = createLogger('books-search');

export async function GET(req: Request) {
  const url = new URL(req.url);
  const input: SearchHandlerInput = {
    query: url.searchParams.get('q') || '',
    filters: parseFilters(url),
  };
  const limit = parseNumberParam(url.searchParams.get('limit'));
  const candidateLimit = parseNumberParam(url.searchParams.get('candidateLimit'));
  if (limit !== undefined) input.limit = limit;
  if (candidateLimit !== undefined) input.candidateLimit = candidateLimit;
  if (url.searchParams.get('sync') === '1') input.sync = true;
  return handleSearch(input);
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as {
      query?: string;
      limit?: number;
      candidateLimit?: number;
      filters?: BookSearchFilters;
      sync?: boolean;
    };
    const input: SearchHandlerInput = {
      query: body.query || '',
    };
    if (body.limit !== undefined) input.limit = body.limit;
    if (body.candidateLimit !== undefined) input.candidateLimit = body.candidateLimit;
    if (body.filters !== undefined) input.filters = body.filters;
    if (body.sync === true) input.sync = true;
    return handleSearch(input);
  } catch (error) {
    logger.error('Books search payload error', { message: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
}

interface SearchHandlerInput {
  query: string;
  limit?: number;
  candidateLimit?: number;
  filters?: BookSearchFilters;
  sync?: boolean;
}

async function handleSearch(input: SearchHandlerInput) {
  try {
    const groupId = getActiveGroupId();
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
