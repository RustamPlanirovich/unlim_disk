import { NextResponse, type NextRequest } from 'next/server';
import { canAccessItem, canUseSection, getAccessProfile, type AccessProfile } from '@/lib/auth/access';
import { countBooks, getBookFacets, listBooks, listBooksByIds, type BookQuery, type BookSortField } from '@/lib/diskIndex/db';
import type { BookFacets } from '@/lib/books/types';
import { ensureDiskIndexReady } from '@/lib/diskIndex/storage';
import { getActiveGroupId } from '@/lib/groups/storage';
import { validateSearchQuery, ValidationError } from '@/lib/core/validation';
import { handleApiError } from '@/lib/api-error';
import { matchesDiskIndexSearch } from '@/lib/search/search';
import type { DiskIndexFileItem } from '@/lib/diskIndex/types';

export const dynamic = 'force-dynamic';

/**
 * One page of the library, plus the counters the page header and the category
 * sidebar show.
 *
 * This replaces the library's old startup routine, which walked the whole index
 * through /api/disk-index?paged=1 — forty sequential requests and ~16 MB of
 * JSON for a forty-thousand-file group — and then filtered, sorted and paged it
 * in the browser. Filtering, sorting and paging happen in SQLite now, so the
 * response holds only the rows actually on screen.
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const SORT_FIELDS: readonly BookSortField[] = ['title', 'author', 'year', 'date', 'size'];

const EMPTY_FACETS: BookFacets = { total: 0, totalSize: 0, authorCount: 0, categories: {} };

function parseSortBy(value: string | null): BookSortField {
  return SORT_FIELDS.includes(value as BookSortField) ? value as BookSortField : 'title';
}

/** Comma-separated book ids, capped so a crafted URL cannot ask for the world. */
function parseIds(value: string | null): number[] {
  if (!value) return [];
  const ids = value.split(',')
    .map(part => Number(part.trim()))
    .filter(id => Number.isInteger(id) && id > 0);
  return [...new Set(ids)].slice(0, MAX_LIMIT);
}

function parseCount(value: string | null, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

/**
 * Whether the caller's ACL lets every file through, in which case SQLite can do
 * the paging. Mirrors the two early-outs in `isPathAllowed` rather than
 * reimplementing path matching — anything more specific takes the slower path
 * below, where the real check runs.
 */
function seesEveryFile(profile: AccessProfile): boolean {
  if (profile.role === 'admin') return true;
  if (profile.restrictFiles) return false;
  const allowed = profile.allowedPaths.trim();
  return allowed === '' || allowed.split(',').map(path => path.trim()).includes('/');
}

function matchesCategory(item: DiskIndexFileItem, category: string): boolean {
  if (!category || category === 'all') return true;
  return (item.category || 'uncategorized') === category;
}

/** The SQL facets, recomputed over the subset of books an ACL leaves visible. */
function facetsFromItems(items: DiskIndexFileItem[]): BookFacets {
  const categories: Record<string, number> = {};
  const authors = new Set<string>();
  let totalSize = 0;

  for (const item of items) {
    const category = item.category || 'uncategorized';
    categories[category] = (categories[category] ?? 0) + 1;
    if (item.author) authors.add(item.author);
    totalSize += item.size ?? 0;
  }

  return { total: items.length, totalSize, authorCount: authors.size, categories };
}

export async function GET(req: NextRequest) {
  try {
    const profile = await getAccessProfile(req);
    if (!profile) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!canUseSection(profile, 'books')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const category = searchParams.get('category') || 'all';
    const search = validateSearchQuery(searchParams.get('q') || '');
    const sortBy = parseSortBy(searchParams.get('sortBy'));
    const sortOrder = searchParams.get('sortOrder') === 'desc' ? 'desc' : 'asc';
    const limit = parseCount(searchParams.get('limit'), DEFAULT_LIMIT, MAX_LIMIT) || DEFAULT_LIMIT;
    const offset = parseCount(searchParams.get('offset'), 0, Number.MAX_SAFE_INTEGER);

    const groupId = getActiveGroupId();
    await ensureDiskIndexReady(groupId);

    // A single book by id, for links that point at one file rather than at a
    // filtered page — the ACL still decides whether it comes back.
    const requestedIds = parseIds(searchParams.get('ids'));
    if (requestedIds.length > 0) {
      const found = profile.restrictFiles
        ? []
        : (await listBooksByIds(groupId, requestedIds)).filter(item => canAccessItem(profile, item));
      return NextResponse.json(
        { items: found, total: found.length, offset: 0, limit: found.length, facets: EMPTY_FACETS },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const query: BookQuery = { category, search, sortBy, sortOrder };

    let items: DiskIndexFileItem[];
    let total: number;
    let facets: BookFacets;

    if (seesEveryFile(profile)) {
      items = await listBooks(groupId, { ...query, limit, offset });
      total = await countBooks(groupId, query);
      facets = await getBookFacets(groupId);
    } else if (profile.restrictFiles) {
      // No file is visible to this caller, so there is nothing to read at all.
      items = [];
      total = 0;
      facets = EMPTY_FACETS;
    } else {
      // A path ACL moves the page boundaries, so the group's books are read in
      // the requested order and filtered here — the same check the rest of the
      // app uses, rather than a second copy of it in SQL. Search and category
      // then reuse the matchers the browser used to run.
      const visible = (await listBooks(groupId, { sortBy, sortOrder }))
        .filter(item => canAccessItem(profile, item));
      facets = facetsFromItems(visible);
      const matched = visible.filter(item => matchesCategory(item, category) && matchesDiskIndexSearch(item, search));
      total = matched.length;
      items = matched.slice(offset, offset + limit);
    }

    return NextResponse.json(
      { items, total, offset, limit, facets },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return handleApiError(error, 'books library GET');
  }
}
