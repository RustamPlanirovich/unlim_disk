/**
 * The numbers behind book collections, in one place shared by server and client.
 *
 * Kept apart from books/collectionQuota because the quota itself reads the
 * settings database: the pages that render these bounds must not pull SQLite
 * into the client bundle.
 */

/** Collections one plain user may generate per calendar month. */
export const DEFAULT_USER_COLLECTIONS_PER_MONTH = 5;
export const MAX_USER_COLLECTIONS_PER_MONTH = 100;

/** Relevant books inside a single collection. */
export const DEFAULT_COLLECTION_BOOK_COUNT = 5;
export const MIN_COLLECTION_BOOK_COUNT = 1;
export const MAX_COLLECTION_BOOK_COUNT = 30;

export function normalizeCollectionBookCount(value: unknown, fallback = DEFAULT_COLLECTION_BOOK_COUNT): number {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(MIN_COLLECTION_BOOK_COUNT, Math.min(MAX_COLLECTION_BOOK_COUNT, parsed));
}
