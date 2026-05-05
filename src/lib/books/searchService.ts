import { createEmbeddingProvider, bufferToFloat32Array, cosineSimilarity, getEmbeddingProviderConfig, type EmbeddingResult } from './embeddingProvider';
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
  if (input.sync === true && groupId) syncBookSearchIndex(groupId);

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
  const keywordCandidates = effectiveQuery ? keywordSearch(effectiveQuery, { ...inputWithFilters, candidateLimit }) : listQualityCandidates({ ...inputWithFilters, candidateLimit });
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
    indexedBookCount: countIndexedBooks(groupId),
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

function keywordSearch(query: string, input: Pick<BookSearchQuery, 'groupId' | 'candidateLimit' | 'filters'>): CandidateScore[] {
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return listQualityCandidates(input);
  const database = getBookSearchDb();
  const filter = buildSqlFilter(input.groupId, input.filters, 'b');
  const rows = database.prepare(`
    SELECT
      b.*,
      '' AS extracted_text,
      bm25(book_search_fts, 5.0, 3.0, 2.0, 1.5, 2.5, 0.5, 1.0) AS bm25_score
    FROM book_search_fts
    JOIN books b ON b.id = book_search_fts.rowid
    WHERE book_search_fts MATCH @ftsQuery
      ${filter.sql}
    ORDER BY bm25_score
    LIMIT @limit
  `).all({ ...filter.params, ftsQuery, limit: input.candidateLimit ?? 100 }) as any[];

  return rows.map(row => ({
    book: rowToBookSearchDocument(row),
    keywordScore: 1 / (1 + Math.max(0, Number(row.bm25_score) || 0)),
    semanticScore: 0,
  }));
}

async function semanticSearch(query: string, input: Pick<BookSearchQuery, 'groupId' | 'candidateLimit' | 'filters'>): Promise<CandidateScore[]> {
  const embedding = await getQueryEmbedding(query);
  if (!embedding) return [];

  const database = getBookSearchDb();
  const filter = buildSqlFilter(input.groupId, input.filters, 'b');
  const limit = input.candidateLimit ?? 100;
  const topK = new SemanticCandidateHeap(limit);
  const rows = database.prepare(`
    SELECT b.*, '' AS extracted_text, e.model, e.dimensions, e.vector, e.content_hash
    FROM book_embeddings e
    JOIN books b ON b.id = e.book_id
    WHERE e.model = @model
      AND e.dimensions = @dimensions
      ${filter.sql}
  `).all({ ...filter.params, model: embedding.model, dimensions: embedding.dimensions }) as any[];

  for (const row of rows) {
    const semanticScore = Math.max(0, cosineSimilarity(embedding.vector, bufferToFloat32Array(row.vector as Buffer)));
    if (semanticScore <= 0) continue;
    topK.push({
      book: rowToBookSearchDocument(row),
      keywordScore: 0,
      semanticScore,
    });
  }

  return topK.toSortedDescending();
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

class SemanticCandidateHeap {
  private readonly items: CandidateScore[] = [];

  constructor(private readonly limit: number) {}

  push(candidate: CandidateScore): void {
    if (this.limit <= 0) return;
    if (this.items.length < this.limit) {
      this.items.push(candidate);
      this.bubbleUp(this.items.length - 1);
      return;
    }
    if (candidate.semanticScore <= (this.items[0]?.semanticScore ?? 0)) return;
    this.items[0] = candidate;
    this.bubbleDown(0);
  }

  toSortedDescending(): CandidateScore[] {
    return [...this.items].sort((a, b) => b.semanticScore - a.semanticScore);
  }

  private bubbleUp(index: number): void {
    let current = index;
    while (current > 0) {
      const parent = Math.floor((current - 1) / 2);
      if ((this.items[parent]?.semanticScore ?? 0) <= (this.items[current]?.semanticScore ?? 0)) break;
      this.swap(parent, current);
      current = parent;
    }
  }

  private bubbleDown(index: number): void {
    let current = index;
    while (true) {
      const left = current * 2 + 1;
      const right = left + 1;
      let smallest = current;
      if ((this.items[left]?.semanticScore ?? Number.POSITIVE_INFINITY) < (this.items[smallest]?.semanticScore ?? Number.POSITIVE_INFINITY)) {
        smallest = left;
      }
      if ((this.items[right]?.semanticScore ?? Number.POSITIVE_INFINITY) < (this.items[smallest]?.semanticScore ?? Number.POSITIVE_INFINITY)) {
        smallest = right;
      }
      if (smallest === current) break;
      this.swap(current, smallest);
      current = smallest;
    }
  }

  private swap(a: number, b: number): void {
    const nextA = this.items[b];
    const nextB = this.items[a];
    if (!nextA || !nextB) return;
    this.items[a] = nextA;
    this.items[b] = nextB;
  }
}

function listQualityCandidates(input: Pick<BookSearchQuery, 'groupId' | 'candidateLimit' | 'filters'>): CandidateScore[] {
  const database = getBookSearchDb();
  const filter = buildSqlFilter(input.groupId, input.filters, 'b');
  const rows = database.prepare(`
    SELECT b.*, '' AS extracted_text
    FROM books b
    WHERE 1 = 1
      ${filter.sql}
    ORDER BY b.metadata_score DESC, b.updated_at DESC, b.id DESC
    LIMIT @limit
  `).all({ ...filter.params, limit: input.candidateLimit ?? 100 }) as any[];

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

function buildSqlFilter(groupId?: string, filters?: BookSearchFilters, alias = 'b'): SqlFilter {
  const clauses = [`${alias}.deleted_at IS NULL`];
  const params: Record<string, unknown> = {};
  if (groupId) {
    clauses.push(`${alias}.group_id = @groupId`);
    params['groupId'] = groupId;
  }
  if (filters?.author) {
    clauses.push(`${alias}.author_normalized LIKE @author`);
    params['author'] = `%${normalizeSearchText(filters.author)}%`;
  }
  if (filters?.category) {
    clauses.push(`${alias}.category = @category`);
    params['category'] = filters.category;
  }
  if (filters?.language) {
    clauses.push(`${alias}.language = @language`);
    params['language'] = filters.language;
  }
  if (Number.isFinite(filters?.yearFrom)) {
    clauses.push(`CAST(${alias}.year AS INTEGER) >= @yearFrom`);
    params['yearFrom'] = filters?.yearFrom;
  }
  if (Number.isFinite(filters?.yearTo)) {
    clauses.push(`CAST(${alias}.year AS INTEGER) <= @yearTo`);
    params['yearTo'] = filters?.yearTo;
  }
  if (filters?.onlyWithDescription) clauses.push(`${alias}.description IS NOT NULL AND ${alias}.description != ''`);
  if (filters?.onlyWithEmbeddings) clauses.push(`${alias}.embedding_model IS NOT NULL AND ${alias}.embedding_model != ''`);
  if (filters?.excludeRead) {
    clauses.push(`NOT EXISTS (SELECT 1 FROM book_user_state us WHERE us.book_id = ${alias}.id AND us.status = 'read')`);
  }
  return { sql: clauses.length ? `AND ${clauses.join(' AND ')}` : '', params };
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
