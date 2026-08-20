import {
  clearEditionGroups,
  createEditionGroup,
  listBooksByGroupForDedup,
} from './searchDb';

export interface RebuildEditionsResult {
  scannedBooks: number;
  editionGroups: number;
  duplicateBooks: number;
}

const TITLE_DISTANCE_RATIO = 0.15;
const MIN_TITLE_LENGTH = 6;

interface DedupBook {
  id: number;
  title: string;
  titleNormalized: string;
  authorNormalized: string;
  metadataScore: number;
  updatedAt: number;
}

export async function rebuildEditionGroups(groupId: string): Promise<RebuildEditionsResult> {
  const books = (await listBooksByGroupForDedup(groupId));
  const eligible = books.filter(book => book.titleNormalized.length >= MIN_TITLE_LENGTH);
  eligible.sort((a, b) => a.titleNormalized.localeCompare(b.titleNormalized));

  const parent: number[] = eligible.map((_, index) => index);
  const find = (i: number): number => {
    while (parent[i]! !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const lookahead = 8;
  for (let i = 0; i < eligible.length; i++) {
    const a = eligible[i]!;
    for (let j = i + 1; j < Math.min(i + 1 + lookahead, eligible.length); j++) {
      const b = eligible[j]!;
      if (!authorsCompatible(a.authorNormalized, b.authorNormalized)) continue;
      const longest = Math.max(a.titleNormalized.length, b.titleNormalized.length);
      if (longest === 0) continue;
      const cap = Math.max(2, Math.floor(longest * TITLE_DISTANCE_RATIO));
      const distance = boundedLevenshtein(a.titleNormalized, b.titleNormalized, cap + 1);
      if (distance <= cap) union(i, j);
    }
  }

  const clusters = new Map<number, number[]>();
  for (let i = 0; i < eligible.length; i++) {
    const root = find(i);
    const list = clusters.get(root) ?? [];
    list.push(i);
    clusters.set(root, list);
  }

  clearEditionGroups(groupId);
  let editionCount = 0;
  let duplicates = 0;

  for (const indices of clusters.values()) {
    if (indices.length < 2) continue;
    const members = indices.map(index => eligible[index]!);
    const primary = pickPrimary(members);
    const longestTitleMember = members.reduce((best, current) =>
      current.titleNormalized.length > best.titleNormalized.length ? current : best,
    );
    createEditionGroup({
      groupId,
      canonicalTitle: longestTitleMember.title || longestTitleMember.titleNormalized,
      canonicalAuthor: primary.authorNormalized,
      members: members.map(member => ({
        bookId: member.id,
        similarity: 1 - normalizedDistance(member, primary),
      })),
      primaryBookId: primary.id,
    });
    editionCount += 1;
    duplicates += members.length - 1;
  }

  return {
    scannedBooks: books.length,
    editionGroups: editionCount,
    duplicateBooks: duplicates,
  };
}

function authorsCompatible(a: string, b: string): boolean {
  if (!a || !b) return true;
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  const cap = Math.max(2, Math.floor(Math.max(a.length, b.length) * 0.2));
  const distance = boundedLevenshtein(a, b, cap + 1);
  return distance <= cap;
}

function pickPrimary(members: DedupBook[]): DedupBook {
  return [...members].sort((a, b) => {
    if (b.metadataScore !== a.metadataScore) return b.metadataScore - a.metadataScore;
    return b.updatedAt - a.updatedAt;
  })[0]!;
}

function normalizedDistance(a: DedupBook, b: DedupBook): number {
  const longest = Math.max(a.titleNormalized.length, b.titleNormalized.length);
  if (longest === 0) return 0;
  return boundedLevenshtein(a.titleNormalized, b.titleNormalized, longest) / longest;
}

function boundedLevenshtein(a: string, b: string, cap: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array(b.length + 1);
  let curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const aChar = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = aChar === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost,
      );
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > cap) return cap;
    [prev, curr] = [curr, prev];
  }

  return prev[b.length] ?? cap;
}
