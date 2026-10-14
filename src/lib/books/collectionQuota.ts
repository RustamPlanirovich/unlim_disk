import { readSettings } from '@/lib/settings/storage';
import { processSingleton } from '@/lib/core/processSingleton';
import { loadBookRecommendations } from './recommendationStorage';
import { readSearchMetaCounter, takeSearchMetaCounterSlot } from './searchDb';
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
 * Usage is the number of *generations* this month, kept in a ledger.
 *
 * It used to be counted from the saved collections, which charged for the
 * wrong thing: a generation that ended in "nothing suitable" was deleted and
 * cost no slot, although the model call behind it had been paid for — so the
 * monthly limit capped nothing. The ledger counts every attempt that reached
 * the model, saved or not, and a deleted collection gives no slot back.
 *
 * A month without a ledger yet starts from the collections saved in it, so
 * usage recorded before the ledger existed is not forgiven.
 */
export function getCollectionQuota(groupId: string, username: string, now = Date.now()): CollectionQuota {
  const limit = getUserCollectionsPerMonth();
  const { start, resetsAt } = monthPeriod(now);
  const used = readSearchMetaCounter(attemptsKey(groupId, username, start))
    ?? countSavedCollections(groupId, username, start, resetsAt);
  return buildQuota(limit, used, start, resetsAt);
}

/**
 * Takes one slot for a generation that is about to call the model.
 *
 * Reserved *before* the call and atomically, so the check and the count are a
 * single step: the old check-then-generate let parallel requests all pass a
 * quota that none of them had been counted against yet.
 */
export function reserveCollectionAttempt(
  groupId: string,
  username: string,
  now = Date.now(),
): { reserved: boolean; quota: CollectionQuota } {
  const limit = getUserCollectionsPerMonth();
  const { start, resetsAt } = monthPeriod(now);
  const slot = takeSearchMetaCounterSlot(
    attemptsKey(groupId, username, start),
    countSavedCollections(groupId, username, start, resetsAt),
    limit,
  );
  return { reserved: slot.taken, quota: buildQuota(limit, slot.value, start, resetsAt) };
}

/**
 * Generations currently running, by username.
 *
 * Process-wide rather than module-level: the standalone build copies a module
 * into every route chunk that imports it, and a per-copy set would let two
 * routes run a generation each for the same person.
 */
const generationsInFlight = processSingleton('books:collection-generations-in-flight', () => new Set<string>());

/**
 * Claims the one generation a user may have running, or returns null when
 * another is still in progress. The returned function releases the claim and
 * is safe to call more than once.
 *
 * One at a time because every generation is a paid model call that can run
 * for minutes: a double click, a retry loop or a script firing requests in
 * parallel would otherwise multiply the bill before the first one finished.
 */
export function beginCollectionGeneration(username: string): (() => void) | null {
  if (generationsInFlight.has(username)) return null;
  generationsInFlight.add(username);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    generationsInFlight.delete(username);
  };
}

function attemptsKey(groupId: string, username: string, periodStart: number): string {
  return `collection-attempts:${groupId}:${encodeURIComponent(username)}:${periodStart}`;
}

function countSavedCollections(groupId: string, username: string, start: number, resetsAt: number): number {
  return loadBookRecommendations(groupId)
    .filter(item => item.createdBy === username && item.createdAt >= start && item.createdAt < resetsAt)
    .length;
}

function buildQuota(limit: number, used: number, periodStart: number, resetsAt: number): CollectionQuota {
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    periodStart,
    resetsAt,
  };
}
