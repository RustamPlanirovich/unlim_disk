import { createEmbeddingProvider, getEmbeddingProviderConfig, type EmbeddingResult } from './embeddingProvider';
import { isEmbeddingStoreEnabled, searchNeighbours } from './embeddingStore';
import { getBooksByFtsRowids, listGroupFtsRowids } from './bookStore';
import { query } from '@/lib/pg/client';
import { syncBookSearchIndex } from './indexer';
import {
  countIndexedBooks,
  getBookSearchDb,
  getSearchWeights,
  listBookSearchEvalQueries,
  listEditionMembershipMap,
  listReadBookIds,
  normalizeSearchText,
  recordBookSearchLatency,
  rowToBookSearchDocument,
  type SearchWeights,
  type StoredBookSearchDocument,
} from './searchDb';
import { parseQueryRules, expandQueryWithLlm, isLlmQueryParserEnabled } from './queryParser';
import { rerankWithLlm, isLlmRerankerEnabled } from './reranker';

export interface BookSearchFilters {
  author?: string;
  category?: string;
  yearFrom?: number;
  yearTo?: number;
  language?: string;
  onlyWithDescription?: boolean;
  onlyWithEmbeddings?: boolean;
  excludeRead?: boolean;
  collapseEditions?: boolean;
}

export interface BookSearchQuery {
  query: string;
  groupId?: string;
  limit?: number;
  candidateLimit?: number;
  filters?: BookSearchFilters;
  sync?: boolean;
  useLlmExpand?: boolean;
  rerank?: boolean;
}

export interface BookSearchResult extends StoredBookSearchDocument {
  keywordScore: number;
  semanticScore: number;
  exactBoost: number;
  combinedScore: number;
  matchReason: string[];
  editionId?: number;
  editionAlternativeBookIds?: number[];
}

export interface BookSearchResponse {
  query: string;
  indexedBookCount: number;
  candidateCount: number;
  durationMs: number;
  results: BookSearchResult[];
}

export interface BookSearchEvalResult {
  id: number;
  query: string;
  expectedBookIds: number[];
  resultCount: number;
  hitsAt20: number;
  hitsAt50: number;
  recallAt20: number;
  recallAt50: number;
  noMetadataTop20: number;
  durationMs: number;
  missingBookIdsAt50: number[];
}

export interface BookSearchEvalResponse {
  queryCount: number;
  evaluatedQueryCount: number;
  expectedBookCount: number;
  recallAt20: number | null;
  recallAt50: number | null;
  noMetadataTop20: number;
  durationMs: number;
  results: BookSearchEvalResult[];
}

interface CandidateScore {
  book: StoredBookSearchDocument;
  keywordScore: number;
  semanticScore: number;
}

interface SqlFilter {
  sql: string;
  params: Record<string, unknown>;
}

interface CachedQueryEmbedding {
  embedding: EmbeddingResult;
  expiresAt: number;
}

const QUERY_EMBEDDING_CACHE_TTL_MS = 30 * 60 * 1000;
const QUERY_EMBEDDING_CACHE_LIMIT = 200;
const queryEmbeddingCache = new Map<string, CachedQueryEmbedding>();

export async function searchBooks(input: BookSearchQuery): Promise<BookSearchResponse> {
  const startedAt = Date.now();
  const response = await executeSearchBooks(input);
  const durationMs = Date.now() - startedAt;
  recordBookSearchLatency({
    query: response.query,
    durationMs,
    resultCount: response.results.length,
    candidateCount: response.candidateCount,
    ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
  });
  return { ...response, durationMs };
}

async function executeSearchBooks(input: BookSearchQuery): Promise<BookSearchResponse> {
  const groupId = input.groupId;
  if (input.sync === true && groupId) await syncBookSearchIndex(groupId);

  const rawQuery = input.query.trim();
  const parsed = parseQueryRules(rawQuery);
  let effectiveQuery = parsed.query;
  const mergedFilters: BookSearchFilters = {
    ...input.filters,
    ...(parsed.filters.author && !input.filters?.author ? { author: parsed.filters.author } : {}),
    ...(parsed.filters.language && !input.filters?.language ? { language: parsed.filters.language } : {}),
    ...(parsed.filters.yearFrom !== undefined && input.filters?.yearFrom === undefined ? { yearFrom: parsed.filters.yearFrom } : {}),
    ...(parsed.filters.yearTo !== undefined && input.filters?.yearTo === undefined ? { yearTo: parsed.filters.yearTo } : {}),
  };

  if (input.useLlmExpand && isLlmQueryParserEnabled() && effectiveQuery.split(/\s+/).length >= 4) {
    const expanded = await expandQueryWithLlm(effectiveQuery).catch(() => null);
    if (expanded?.expandedQuery) {
      effectiveQuery = `${effectiveQuery} ${expanded.synonyms.join(' ')}`.trim();
    }
  }

  const inputWithFilters = { ...input, filters: mergedFilters };
  const limit = clampNumber(input.limit, 20, 1, 200);
  const candidateLimit = clampNumber(input.candidateLimit, Math.max(limit * 5, 100), limit, 1000);
  const keywordCandidates = effectiveQuery
    ? await keywordSearch(effectiveQuery, { ...inputWithFilters, candidateLimit })
    : await listQualityCandidates({ ...inputWithFilters, candidateLimit });
  const semanticCandidates = effectiveQuery ? await semanticSearch(effectiveQuery, { ...inputWithFilters, candidateLimit }) : [];

  const weights = groupId ? getSearchWeights(groupId) : undefined;
  let merged = mergeCandidates(effectiveQuery, keywordCandidates, semanticCandidates, weights);

  if (mergedFilters.excludeRead && groupId) {
    const readSet = new Set(listReadBookIds(groupId));
    merged = merged.filter(result => !readSet.has(result.id));
  }

  if (mergedFilters.collapseEditions && groupId) {
    merged = collapseEditions(merged, groupId);
  }

  if (input.rerank && isLlmRerankerEnabled() && merged.length > 5) {
    merged = await rerankWithLlm(rawQuery || effectiveQuery, merged);
  }

  return {
    query: rawQuery,
    indexedBookCount: await countIndexedBooks(groupId),
    candidateCount: merged.length,
    durationMs: 0,
    results: merged.slice(0, limit),
  };
}

export async function findRecommendationCandidates(topic: string, options: Omit<BookSearchQuery, 'query'> = {}): Promise<BookSearchResponse> {
  const response = await searchBooks({
    ...options,
    query: topic,
    limit: options.limit ?? 80,
    candidateLimit: options.candidateLimit ?? 500,
  });
  if (response.results.length > 0) return response;

  return searchBooks({
    ...options,
    query: '',
    limit: options.limit ?? 80,
    candidateLimit: options.candidateLimit ?? 500,
    sync: false,
  });
}

export async function runBookSearchEvaluation(groupId: string): Promise<BookSearchEvalResponse> {
  const startedAt = Date.now();
  const evalQueries = listBookSearchEvalQueries(groupId);
  const results: BookSearchEvalResult[] = [];

  for (const evalQuery of evalQueries) {
    if (evalQuery.expectedBookIds.length === 0) continue;
    const response = await searchBooks({
      groupId,
      query: evalQuery.query,
      limit: 50,
      candidateLimit: 500,
    });
    const expected = new Set(evalQuery.expectedBookIds);
    const top20 = response.results.slice(0, 20);
    const top50 = response.results.slice(0, 50);
    const hitsAt20 = top20.filter(result => expected.has(result.id)).length;
    const hitsAt50 = top50.filter(result => expected.has(result.id)).length;
    const foundAt50 = new Set(top50.map(result => result.id));
    results.push({
      id: evalQuery.id,
      query: evalQuery.query,
      expectedBookIds: evalQuery.expectedBookIds,
      resultCount: response.results.length,
      hitsAt20,
      hitsAt50,
      recallAt20: roundScore(hitsAt20 / evalQuery.expectedBookIds.length),
      recallAt50: roundScore(hitsAt50 / evalQuery.expectedBookIds.length),
      noMetadataTop20: top20.filter(result => result.metadataScore < 0.35).length,
      durationMs: response.durationMs,
      missingBookIdsAt50: evalQuery.expectedBookIds.filter(id => !foundAt50.has(id)),
    });
  }

  const expectedBookCount = results.reduce((sum, result) => sum + result.expectedBookIds.length, 0);
  const recallAt20 = results.length > 0
    ? roundScore(results.reduce((sum, result) => sum + result.recallAt20, 0) / results.length)
    : null;
  const recallAt50 = results.length > 0
    ? roundScore(results.reduce((sum, result) => sum + result.recallAt50, 0) / results.length)
    : null;

  return {
    queryCount: evalQueries.length,
    evaluatedQueryCount: results.length,
    expectedBookCount,
    recallAt20,
    recallAt50,
    noMetadataTop20: results.reduce((sum, result) => sum + result.noMetadataTop20, 0),
    durationMs: Date.now() - startedAt,
    results,
  };
}

/**
 * Keyword candidates.
 *
 * FTS5 stays in SQLite and is now used as what it is — an index: it answers
 * with ids and a relevance score, and the book rows behind those ids come from
 * Postgres. That also means the ranking is unchanged by the move, which is the
 * point: the weights you tune should not shift under you because the rows
 * changed address.
 */
async function keywordSearch(query: string, input: Pick<BookSearchQuery, 'groupId' | 'candidateLimit' | 'filters'>): Promise<CandidateScore[]> {
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return listQualityCandidates(input);
  const limit = input.candidateLimit ?? 100;

  /*
   * The group is part of the match, ahead of the LIMIT. It used to be applied
   * afterwards, to whatever the LIMIT let through from every disk at once — so
   * another disk holding the same books (a backup is a full copy) took the
   * slots, and the disk actually searched came back with half its hits, or
   * none. The FTS table has no group column; the group's own rowids stand in.
   *
   * `+rowid` keeps the list a filter on the match rather than an index the
   * planner might drive the query from — one FTS seek per book in the group.
   */
  const groupRowids = input.groupId !== undefined && input.groupId !== '' ? await listGroupFtsRowids(input.groupId) : null;
  if (groupRowids !== null && groupRowids.length === 0) return [];
  const groupClause = groupRowids !== null ? 'AND +rowid IN (SELECT value FROM json_each(@groupRowids))' : '';

  // Over-fetched, because the book-side filters (author, year, …) are applied
  // afterwards and will throw some of these away.
  const matches = getBookSearchDb().prepare(`
    SELECT
      rowid AS id,
      bm25(book_search_fts, 5.0, 3.0, 2.0, 1.5, 2.5, 0.5, 1.0) AS bm25_score
    FROM book_search_fts
    WHERE book_search_fts MATCH @ftsQuery
      ${groupClause}
    ORDER BY bm25_score
    LIMIT @limit
  `).all({
    ftsQuery,
    limit: limit * 4,
    ...(groupRowids !== null ? { groupRowids: JSON.stringify(groupRowids) } : {}),
  }) as Array<{ id: number; bm25_score: number }>;
  if (matches.length === 0) return [];

  // FTS5 answers with its own rowid, which is the surrogate the book carries
  // precisely because a group and an id together will not fit in one integer.
  const scoreByRowid = new Map(matches.map(row => [Number(row.id), Number(row.bm25_score) || 0]));
  const found = await getBooksByFtsRowids([...scoreByRowid.keys()]);
  const inGroup = found.filter(row => !input.groupId || row.group_id === input.groupId);
  const rows = await selectBooksByIds(inGroup.map(row => Number(row.id)), input.groupId, input.filters);

  // Keyed by group and id together: the same id in two groups is two different
  // books, which is the whole reason the surrogate exists.
  const bm25ByBook = new Map(inGroup.map(row =>
    [`${row.group_id}:${Number(row.id)}`, scoreByRowid.get(Number(row.fts_rowid)) ?? 0]));

  /*
   * bm25() scores a better match *lower*, and for these weights it is always
   * negative. The old formula ran it through `max(0, score)`, which turned
   * every hit into exactly 1 — so keyword relevance had no say in the ranking
   * at all, and a book matching the query word for word lost to any book with
   * a fuller card. The magnitude is what carries the signal, so it is used,
   * scaled into 0..1 across the candidates to sit alongside the semantic score.
   */
  const scored = rows.map(row => ({
    book: rowToBookSearchDocument(row),
    relevance: -(bm25ByBook.get(`${row.group_id}:${Number(row.id)}`) ?? 0),
  }));
  const best = Math.max(...scored.map(item => item.relevance), 0);
  const worst = Math.min(...scored.map(item => item.relevance), best);
  const span = best - worst;

  return scored
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, limit)
    .map(item => ({
      book: item.book,
      keywordScore: span > 0 ? (item.relevance - worst) / span : 1,
      semanticScore: 0,
    }));
}

/**
 * How many more neighbours to ask the index for than the caller wants.
 *
 * The vector index knows nothing about categories, authors or years — those
 * live in the book rows. Over-fetching lets the filter throw candidates away
 * without immediately running out of them; when it throws away too many, the
 * strict pass below takes over.
 */
const SEMANTIC_OVERFETCH = 4;
/** A filter this selective is better answered by handing the index the ids. */
const SEMANTIC_STRICT_ID_LIMIT = 20_000;

/**
 * Nearest books by meaning, ranked by pgvector.
 *
 * This used to read every stored vector into the process and score them in
 * JavaScript — forty thousand of them per query, and worse with a wider model.
 * The scoring happens in the index now; SQLite is left to do what it is good
 * at, which is answering questions about the book rows themselves.
 */
async function semanticSearch(query: string, input: Pick<BookSearchQuery, 'groupId' | 'candidateLimit' | 'filters'>): Promise<CandidateScore[]> {
  if (!isEmbeddingStoreEnabled()) return [];
  const embedding = await getQueryEmbedding(query);
  if (!embedding) return [];

  const limit = input.candidateLimit ?? 100;
  const neighbours = await searchNeighbours({
    vector: embedding.vector,
    model: embedding.model,
    ...(input.groupId ? { groupId: input.groupId } : {}),
    limit: limit * SEMANTIC_OVERFETCH,
  });
  const candidates = await loadSemanticCandidates(neighbours, input, limit);
  if (candidates.length >= limit || neighbours.length === 0) return candidates;

  // The filter ate most of the neighbourhood, so ask again over exactly the
  // books that can qualify rather than hoping a wider net catches them.
  const allowedIds = await listFilteredBookIds(input.groupId, input.filters, SEMANTIC_STRICT_ID_LIMIT);
  if (allowedIds.length === 0) return candidates;
  const strict = await searchNeighbours({
    vector: embedding.vector,
    model: embedding.model,
    ...(input.groupId ? { groupId: input.groupId } : {}),
    bookIds: allowedIds,
    limit,
  });
  return loadSemanticCandidates(strict, input, limit);
}

/** Turns ranked ids into scored books, dropping whatever the filter excludes. */
async function loadSemanticCandidates(
  neighbours: Array<{ bookId: number; similarity: number }>,
  input: Pick<BookSearchQuery, 'groupId' | 'filters'>,
  limit: number,
): Promise<CandidateScore[]> {
  if (neighbours.length === 0) return [];
  const similarityById = new Map(neighbours.map(item => [item.bookId, item.similarity]));
  const rows = await selectBooksByIds([...similarityById.keys()], input.groupId, input.filters);

  const scored = rows.map(row => ({
    book: rowToBookSearchDocument(row),
    keywordScore: 0,
    semanticScore: Math.max(0, similarityById.get(Number(row.id)) ?? 0),
  })).filter(candidate => candidate.semanticScore > 0);

  scored.sort((a, b) => b.semanticScore - a.semanticScore);
  return scored.slice(0, limit);
}

async function selectBooksByIds(ids: number[], groupId?: string, filters?: BookSearchFilters): Promise<any[]> {
  const wanted = ids.filter(Number.isInteger);
  if (wanted.length === 0) return [];
  const readIds = filters?.excludeRead && groupId ? listReadBookIds(groupId) : undefined;
  const filter = buildBookFilter(groupId, filters, 'b', 2, readIds);
  return query<any>(
    `
      SELECT b.*
      FROM book_documents b
      WHERE b.id = ANY($1::bigint[])
        AND ${filter.sql}
    `,
    [wanted, ...filter.params],
  );
}

async function listFilteredBookIds(groupId: string | undefined, filters: BookSearchFilters | undefined, limit: number): Promise<number[]> {
  const readIds = filters?.excludeRead && groupId ? listReadBookIds(groupId) : undefined;
  const filter = buildBookFilter(groupId, filters, 'b', 1, readIds);
  const rows = await query<{ id: number }>(
    `SELECT b.id FROM book_documents b WHERE ${filter.sql} LIMIT $${filter.params.length + 1}`,
    [...filter.params, limit],
  );
  return rows.map(row => Number(row.id));
}

async function getQueryEmbedding(query: string): Promise<EmbeddingResult | null> {
  const config = getEmbeddingProviderConfig();
  if (!config.enabled || !config.model) return null;
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return null;
  const cacheKey = `${config.model}:${config.dimensions ?? 'dynamic'}:${normalizedQuery}`;
  const now = Date.now();
  const cached = queryEmbeddingCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.embedding;
  if (cached) queryEmbeddingCache.delete(cacheKey);

  const provider = createEmbeddingProvider();
  const embedding = await provider.createEmbedding({
    id: 0,
    title: query,
    author: '',
    year: '',
    category: '',
    tags: [],
    description: query,
    path: '',
    extractedText: '',
  });
  if (!embedding) return null;
  queryEmbeddingCache.set(cacheKey, { embedding, expiresAt: now + QUERY_EMBEDDING_CACHE_TTL_MS });
  trimQueryEmbeddingCache(now);
  return embedding;
}

function trimQueryEmbeddingCache(now = Date.now()): void {
  for (const [key, value] of queryEmbeddingCache) {
    if (value.expiresAt <= now) queryEmbeddingCache.delete(key);
  }
  while (queryEmbeddingCache.size > QUERY_EMBEDDING_CACHE_LIMIT) {
    const oldest = queryEmbeddingCache.keys().next().value as string | undefined;
    if (!oldest) break;
    queryEmbeddingCache.delete(oldest);
  }
}

async function listQualityCandidates(input: Pick<BookSearchQuery, 'groupId' | 'candidateLimit' | 'filters'>): Promise<CandidateScore[]> {
  const readIds = input.filters?.excludeRead && input.groupId ? listReadBookIds(input.groupId) : undefined;
  const filter = buildBookFilter(input.groupId, input.filters, 'b', 1, readIds);
  const rows = await query<any>(
    `
      SELECT b.*
      FROM book_documents b
      WHERE ${filter.sql}
      ORDER BY b.metadata_score DESC, b.updated_at DESC, b.id DESC
      LIMIT $${filter.params.length + 1}
    `,
    [...filter.params, input.candidateLimit ?? 100],
  );

  return rows.map(row => ({
    book: rowToBookSearchDocument(row),
    keywordScore: 0,
    semanticScore: 0,
  }));
}

function mergeCandidates(query: string, keyword: CandidateScore[], semantic: CandidateScore[], weights?: SearchWeights): BookSearchResult[] {
  const byId = new Map<number, CandidateScore>();
  for (const candidate of [...keyword, ...semantic]) {
    const current = byId.get(candidate.book.id);
    if (!current) {
      byId.set(candidate.book.id, { ...candidate });
      continue;
    }
    current.keywordScore = Math.max(current.keywordScore, candidate.keywordScore);
    current.semanticScore = Math.max(current.semanticScore, candidate.semanticScore);
  }

  const scored = Array.from(byId.values())
    .map(candidate => scoreCandidate(query, candidate, weights))
    .sort((a, b) => b.combinedScore - a.combinedScore || b.metadataScore - a.metadataScore || a.filename.localeCompare(b.filename));
  return applyDiversityPenalty(scored);
}

function scoreCandidate(query: string, candidate: CandidateScore, weights?: SearchWeights): BookSearchResult {
  const exactBoost = calculateExactBoost(query, candidate.book);
  const hasSemantic = candidate.semanticScore > 0;
  const w = weights ?? { keyword: 0.45, semantic: 0.35, metadata: 0.10, exact: 0.07, content: 0.03 };
  const combinedScore = hasSemantic
    ? candidate.keywordScore * w.keyword + candidate.semanticScore * w.semantic + candidate.book.metadataScore * w.metadata + exactBoost * w.exact + candidate.book.contentScore * w.content
    : candidate.keywordScore * (w.keyword + w.semantic * 0.86) + candidate.book.metadataScore * (w.metadata + 0.05) + exactBoost * (w.exact + 0.03);

  return {
    ...candidate.book,
    keywordScore: roundScore(candidate.keywordScore),
    semanticScore: roundScore(candidate.semanticScore),
    exactBoost: roundScore(exactBoost),
    combinedScore: roundScore(combinedScore),
    matchReason: buildMatchReason(query, candidate, exactBoost),
  };
}

function buildMatchReason(query: string, candidate: CandidateScore, exactBoost: number): string[] {
  const reasons: string[] = [];
  if (candidate.keywordScore > 0) reasons.push('keyword');
  if (candidate.semanticScore > 0) reasons.push('semantic');
  if (exactBoost >= 0.75) reasons.push('exact');
  if (candidate.book.metadataScore >= 0.7) reasons.push('metadata');

  const normalized = normalizeSearchText(query);
  if (normalized) {
    const tokens = normalized.split(' ').filter(token => token.length > 3);
    const title = candidate.book.titleNormalized;
    const author = candidate.book.authorNormalized;
    const tags = normalizeSearchText(candidate.book.tags.join(' '));
    if (tokens.some(token => title.includes(token))) reasons.push('title');
    if (tokens.some(token => author.includes(token))) reasons.push('author');
    if (tokens.some(token => tags.includes(token))) reasons.push('tags');
  }

  return [...new Set(reasons)].slice(0, 6);
}

function applyDiversityPenalty(results: BookSearchResult[]): BookSearchResult[] {
  const seen = new Map<string, number>();
  return results
    .map(result => {
      const key = normalizeSearchText((result.title || result.filename).replace(/\.[^.]+$/, ''));
      if (!key) return result;
      const count = seen.get(key) || 0;
      seen.set(key, count + 1);
      if (count === 0) return result;
      return {
        ...result,
        combinedScore: roundScore(result.combinedScore * Math.max(0.35, 0.72 - count * 0.12)),
        matchReason: [...new Set([...result.matchReason, 'duplicate'])],
      };
    })
    .sort((a, b) => b.combinedScore - a.combinedScore || b.metadataScore - a.metadataScore || a.filename.localeCompare(b.filename));
}

function collapseEditions(results: BookSearchResult[], groupId: string): BookSearchResult[] {
  const membership = listEditionMembershipMap(groupId);
  if (membership.size === 0) return results;
  const seenEditions = new Map<number, BookSearchResult>();
  const out: BookSearchResult[] = [];
  for (const result of results) {
    const info = membership.get(result.id);
    if (!info) {
      out.push(result);
      continue;
    }
    const existing = seenEditions.get(info.editionId);
    if (!existing) {
      const enriched: BookSearchResult = {
        ...result,
        editionId: info.editionId,
        editionAlternativeBookIds: [],
      };
      seenEditions.set(info.editionId, enriched);
      out.push(enriched);
    } else {
      existing.editionAlternativeBookIds = [...(existing.editionAlternativeBookIds ?? []), result.id];
    }
  }
  return out;
}

function calculateExactBoost(query: string, book: StoredBookSearchDocument): number {
  const normalized = normalizeSearchText(query);
  if (!normalized) return 0;
  const fields = [
    book.titleNormalized,
    book.authorNormalized,
    normalizeSearchText(book.filename),
    normalizeSearchText(book.category),
    normalizeSearchText(book.tags.join(' ')),
    normalizeSearchText(book.description),
  ];
  let boost = 0;
  for (const field of fields) {
    if (!field) continue;
    if (field === normalized) boost = Math.max(boost, 1);
    else if (field.includes(normalized)) boost = Math.max(boost, 0.75);
    else if (normalized.split(' ').some(token => token.length > 3 && field.includes(token))) boost = Math.max(boost, 0.35);
  }
  return boost;
}

/**
 * The book-side filter, as a fragment for a Postgres query.
 *
 * Placeholders are numbered from a running counter rather than named, because
 * callers splice this into queries that already carry parameters of their own.
 */
function buildBookFilter(
  groupId: string | undefined,
  filters: BookSearchFilters | undefined,
  alias: string,
  startIndex: number,
  readBookIds?: number[],
): { sql: string; params: unknown[] } {
  const clauses = [`${alias}.deleted_at IS NULL`];
  const params: unknown[] = [];
  const next = (value: unknown): string => {
    params.push(value);
    return `$${startIndex + params.length - 1}`;
  };

  if (groupId) clauses.push(`${alias}.group_id = ${next(groupId)}`);
  if (filters?.author) clauses.push(`${alias}.author_normalized LIKE ${next(`%${normalizeSearchText(filters.author)}%`)}`);
  if (filters?.category) clauses.push(`${alias}.category = ${next(filters.category)}`);
  if (filters?.language) clauses.push(`${alias}.language = ${next(filters.language)}`);
  if (Number.isFinite(filters?.yearFrom)) {
    clauses.push(`NULLIF(regexp_replace(${alias}.year, '\\D', '', 'g'), '')::int >= ${next(filters?.yearFrom)}`);
  }
  if (Number.isFinite(filters?.yearTo)) {
    clauses.push(`NULLIF(regexp_replace(${alias}.year, '\\D', '', 'g'), '')::int <= ${next(filters?.yearTo)}`);
  }
  if (filters?.onlyWithDescription) clauses.push(`${alias}.description IS NOT NULL AND ${alias}.description <> ''`);
  if (filters?.onlyWithEmbeddings) clauses.push(`${alias}.embedding_model IS NOT NULL AND ${alias}.embedding_model <> ''`);
  // Reading state is per person and still local, so it arrives as a list of ids
  // rather than as a subquery.
  if (filters?.excludeRead && readBookIds && readBookIds.length > 0) {
    clauses.push(`NOT (${alias}.id = ANY(${next(readBookIds)}::int[]))`);
  }

  return { sql: clauses.join(' AND '), params };
}

function buildFtsQuery(query: string): string {
  const phrases = [...query.matchAll(/"([^"]+)"/g)]
    .map(match => match[1])
    .filter((value): value is string => Boolean(value?.trim()))
    .map(value => `"${value.replace(/"/g, '""')}"`);

  const plain = query.replace(/"[^"]+"/g, ' ');
  const tokens = plain.match(/[\p{L}\p{N}]{2,}/gu) || [];
  const terms = [
    ...phrases,
    ...tokens.slice(0, 12).map(token => `${token.replace(/"/g, '""')}*`),
  ];
  return terms.join(' OR ');
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(numberValue)));
}

function roundScore(value: number): number {
  return Math.round(value * 10000) / 10000;
}
