import { readSettings } from '@/lib/settings/storage';
import { loadBookRecommendations } from './recommendationStorage';
import { DEFAULT_USER_COLLECTIONS_PER_MONTH, MAX_USER_COLLECTIONS_PER_MONTH } from './collectionLimits';

/**
 * Monthly collection quota for a plain user.
 *
 * Users generate collections themselves and every generation costs an LLM call,
 * so the count per month is capped by an admin setting rather than by trust. The
 * per-collection book count is a request parameter instead (see
 * books/collectionLimits): the same person may legitimately want three books for
 * one topic and twenty for another.
 */

export interface CollectionQuota {
  /** Collections per calendar month; 0 means the admin switched creation off. */
  limit: number;
  used: number;
  remaining: number;
  /** Start of the current calendar month, and the moment the quota resets. */
  periodStart: number;
  resetsAt: number;
}

export function getUserCollectionsPerMonth(): number {
  const raw = readSettings().userCollectionsPerMonth;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_USER_COLLECTIONS_PER_MONTH;
  return Math.max(0, Math.min(MAX_USER_COLLECTIONS_PER_MONTH, Math.floor(raw)));
}

/** Calendar month in the server's timezone — the unit the admin setting names. */
export function monthPeriod(now = Date.now()): { start: number; resetsAt: number } {
  const date = new Date(now);
  const start = new Date(date.getFullYear(), date.getMonth(), 1).getTime();
  const resetsAt = new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime();
  return { start, resetsAt };
}

/**
 * Usage is counted from the stored collections themselves rather than from a
 * separate ledger: it is the same list the user sees, so "3 из 5" always matches
 * what is on their screen.
 */
export function getCollectionQuota(groupId: string, username: string, now = Date.now()): CollectionQuota {
  const limit = getUserCollectionsPerMonth();
  const { start, resetsAt } = monthPeriod(now);
  const used = loadBookRecommendations(groupId)
    .filter(item => item.createdBy === username && item.createdAt >= start && item.createdAt < resetsAt)
    .length;

  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    periodStart: start,
    resetsAt,
  };
}
