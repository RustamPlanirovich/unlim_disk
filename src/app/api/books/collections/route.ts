import { NextResponse, type NextRequest } from 'next/server';
import {
  browsableDisksFor, canAccessItem, canUseSection, defaultGroupIdFor, getAccessProfile, type AccessProfile,
} from '@/lib/auth/access';
import { getItemById } from '@/lib/diskIndex/db';
import { ensureDiskIndexReady } from '@/lib/diskIndex/storage';
import { handleApiError } from '@/lib/api-error';
import {
  deleteBookRecommendation,
  loadBookRecommendations,
  type SavedBookRecommendation,
  type SavedRecommendedBook,
} from '@/lib/books/recommendationStorage';
import { normalizeCollectionBookCount } from '@/lib/books/collectionLimits';
import {
  beginCollectionGeneration, getCollectionQuota, reserveCollectionAttempt, type CollectionQuota,
} from '@/lib/books/collectionQuota';
import { generateRecommendation, RecommendationError } from '@/lib/books/recommendationService';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES, type BookItem } from '@/lib/books/types';
import type { DiskIndexItem } from '@/lib/diskIndex/types';

export const dynamic = 'force-dynamic';

/**
 * The collections a plain user works with.
 *
 * The analytics endpoints stay admin-only: they expose the search index, the
 * worker, the prompts and the LLM budget. A user only needs the finished result,
 * so GET hands back exactly that — the text of a collection plus the books
 * behind it, already resolved and filtered through the caller's file ACL, so the
 * page never has to pull the whole disk index to render a title.
 *
 * POST lets a user generate their own collection. It runs the same pipeline as
 * the admin screen, but the result is private to its author, the model only
 * sees books the author may open, one generation per user runs at a time, and
 * every generation that reaches the model spends one slot of the monthly quota
 * the admin configures in settings — whether or not a collection comes of it.
 */

interface CollectionBook {
  bookId: number;
  priority: number;
  section?: string;
  why?: string;
  useFor?: string;
  checkYourself?: string;
  keyQuestions: string[];
  /** Metadata the reader modal needs; already checked against the caller's ACL. */
  book: BookItem;
}

interface CollectionPhase {
  title: string;
  duration?: string;
  goal?: string;
  bookIds: number[];
  tasks: string[];
  selfCheck: string[];
}

interface Collection {
  /** Which disk the collection and its books live on; the page labels them. */
  groupId: string;
  id: string;
  title: string;
  topic: string;
  pitch?: string;
  answer?: string;
  mustHaveRationale?: string;
  reasons: string[];
  learningPath: string[];
  practiceTasks: string[];
  selfCheck: string[];
  books: CollectionBook[];
  studyPlan?: {
    title?: string;
    duration?: string;
    phases: CollectionPhase[];
    rules: string[];
    checkpoints: string[];
  };
  createdAt: number;
  updatedAt: number;
  /** True when the caller generated this collection themselves. */
  own: boolean;
}

function asBookItem(item: DiskIndexItem | null): BookItem | null {
  if (!item || item.type !== 'file') return null;
  if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return item as BookItem;
  const ext = item.filename.split('.').pop()?.toLowerCase();
  return ext && BOOK_EXTENSIONS.includes(ext) ? item as BookItem : null;
}

/** Resolves one saved entry, dropping books this caller may not see. */
async function resolveBook(profile: AccessProfile, groupId: string, entry: SavedRecommendedBook): Promise<CollectionBook | null> {
  // A book the AI rejected is bookkeeping for the admin, not part of the result.
  if (entry.aiStatus === 'rejected') return null;

  const item = await getItemById(groupId, entry.bookId);
  if (!item || !canAccessItem(profile, item)) return null;
  const book = asBookItem(item);
  if (!book) return null;

  const resolved: CollectionBook = {
    bookId: entry.bookId,
    priority: entry.priority,
    keyQuestions: entry.keyQuestions,
    // The disk goes with the book, or the reader modal would stream whatever
    // file carries this id on the default disk.
    book: { ...book, groupId },
  };
  if (entry.section) resolved.section = entry.section;
  if (entry.why) resolved.why = entry.why;
  if (entry.useFor) resolved.useFor = entry.useFor;
  if (entry.checkYourself) resolved.checkYourself = entry.checkYourself;
  return resolved;
}

async function toCollection(profile: AccessProfile, groupId: string, saved: SavedBookRecommendation): Promise<Collection | null> {
  const resolved = await Promise.all(saved.books.map(entry => resolveBook(profile, groupId, entry)));
  const books = resolved
    .filter((entry): entry is CollectionBook => entry !== null)
    .sort((a, b) => a.priority - b.priority);

  // Nothing left to read: either the files are gone or none of them are the
  // caller's to open. Either way the collection is noise on their screen.
  if (books.length === 0) return null;

  const visibleIds = new Set(books.map(entry => entry.bookId));
  const collection: Collection = {
    id: saved.id,
    groupId,
    title: saved.title || 'Подборка книг',
    topic: saved.topic,
    reasons: saved.reasons,
    learningPath: saved.learningPath,
    practiceTasks: saved.practiceTasks,
    selfCheck: saved.selfCheck,
    books,
    createdAt: saved.createdAt,
    updatedAt: saved.updatedAt,
    own: Boolean(saved.createdBy) && saved.createdBy === profile.username,
  };
  if (saved.pitch) collection.pitch = saved.pitch;
  if (saved.answer) collection.answer = saved.answer;
  if (saved.mustHaveRationale) collection.mustHaveRationale = saved.mustHaveRationale;

  if (saved.studyPlan) {
    collection.studyPlan = {
      phases: saved.studyPlan.phases.map(phase => {
        const next: CollectionPhase = {
          title: phase.title,
          bookIds: phase.bookIds.filter(id => visibleIds.has(id)),
          tasks: phase.tasks,
          selfCheck: phase.selfCheck,
        };
        if (phase.duration) next.duration = phase.duration;
        if (phase.goal) next.goal = phase.goal;
        return next;
      }),
      rules: saved.studyPlan.rules,
      checkpoints: saved.studyPlan.checkpoints,
    };
    if (saved.studyPlan.title) collection.studyPlan.title = saved.studyPlan.title;
    if (saved.studyPlan.duration) collection.studyPlan.duration = saved.studyPlan.duration;
  }

  return collection;
}

/**
 * A private collection belongs to its author. Everything an admin generates on
 * the analytics screen stays shared, which is also what collections saved before
 * ownership existed are treated as.
 */
function isVisibleTo(profile: AccessProfile, saved: SavedBookRecommendation): boolean {
  if (profile.role === 'admin') return true;
  if (saved.visibility !== 'private') return true;
  return saved.createdBy === profile.username;
}

/** Admins create collections on the analytics screen and are not metered here. */
function quotaFor(profile: AccessProfile, groupId: string): CollectionQuota | null {
  return profile.role === 'admin' ? null : getCollectionQuota(groupId, profile.username);
}

function quotaExhaustedMessage(quota: CollectionQuota): string {
  return quota.limit === 0
    ? 'Создание подборок отключено администратором.'
    : `Лимит подборок исчерпан: ${quota.used} из ${quota.limit} за этот месяц. Новые слоты появятся ${new Date(quota.resetsAt).toLocaleDateString('ru-RU')}.`;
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

    // Collections are stored per disk, so the list is the union over every disk
    // this reader may browse, newest first regardless of which disk it came from.
    // Each one carries its disk, because with two of them in one list "where does
    // this book live" is no longer obvious.
    const disks = browsableDisksFor(profile);
    await Promise.all(disks.map(disk => ensureDiskIndexReady(disk.id)));

    const perDisk = await Promise.all(disks.map(async disk => {
      const resolved = await Promise.all(
        loadBookRecommendations(disk.id)
          .filter(saved => isVisibleTo(profile, saved))
          .map(saved => toCollection(profile, disk.id, saved)));
      return resolved.filter((collection): collection is Collection => collection !== null);
    }));
    const collections = perDisk.flat().sort((a, b) => b.updatedAt - a.updatedAt);

    return NextResponse.json({
      collections,
      disks,
      // The quota belongs to the disk a new collection would be created on,
      // which is the one POST below writes to.
      quota: quotaFor(profile, defaultGroupIdFor(profile)),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return handleApiError(error, 'books collections GET');
  }
}

export async function POST(req: NextRequest) {
  try {
    const profile = await getAccessProfile(req);
    if (!profile) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!canUseSection(profile, 'books')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({})) as { topic?: unknown; bookCount?: unknown };
    const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
    if (topic.length < 2) {
      return NextResponse.json({ error: 'Опишите тему подборки' }, { status: 400 });
    }
    const bookCount = normalizeCollectionBookCount(body.bookCount);

    // The caller's own default disk, not the active one unconditionally: an
    // account granted only a secondary disk would otherwise have its collection
    // generated over a library it cannot read, and then see nothing in it.
    const groupId = defaultGroupIdFor(profile);
    if (!groupId) {
      return NextResponse.json({ error: 'Нет доступного диска для подборки' }, { status: 403 });
    }
    // The cheap early answer; the binding check is the reservation further
    // down, taken atomically right before the model is called.
    const quota = quotaFor(profile, groupId);
    if (quota && quota.remaining <= 0) {
      return NextResponse.json({ error: quotaExhaustedMessage(quota), quota }, { status: 429 });
    }

    const finishGeneration = beginCollectionGeneration(profile.username);
    if (!finishGeneration) {
      return NextResponse.json({
        error: 'Предыдущая подборка ещё создаётся. Дождитесь её и попробуйте снова.',
        quota,
      }, { status: 429 });
    }

    try {
      await ensureDiskIndexReady(groupId);
      const username = profile.username;
      const saved = await generateRecommendation(groupId, topic, {
        bookCount,
        createdBy: username,
        // Admins generate shared collections; a user's own request is theirs alone.
        visibility: profile.role === 'admin' ? 'shared' : 'private',
        canRead: item => canAccessItem(profile, item),
        ...(quota ? {
          beforeLlmCall: () => {
            const reservation = reserveCollectionAttempt(groupId, username);
            if (!reservation.reserved) {
              throw new RecommendationError(quotaExhaustedMessage(reservation.quota), 429);
            }
          },
        } : {}),
      });

      const collection = await toCollection(profile, groupId, saved);
      if (!collection) {
        // The model picked nothing usable. The empty record goes, but the slot
        // stays spent: the call behind it was paid for all the same, and
        // refunding it is what made the limit endlessly retryable.
        deleteBookRecommendation(groupId, saved.id);
        return NextResponse.json({
          error: 'По этой теме не нашлось подходящих книг. Попробуйте сформулировать иначе.',
          quota: quotaFor(profile, groupId),
        }, { status: 422 });
      }

      return NextResponse.json({
        collection,
        quota: quotaFor(profile, groupId),
      }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      if (error instanceof RecommendationError) {
        // The quota goes back with a failure too: a generation that reached
        // the model has used a slot, and the page shows the counter it is given.
        const payload: Record<string, unknown> = { error: error.message, quota: quotaFor(profile, groupId) };
        if (error.details !== undefined) payload['details'] = error.details;
        return NextResponse.json(payload, { status: error.status });
      }
      throw error;
    } finally {
      finishGeneration();
    }
  } catch (error) {
    return handleApiError(error, 'books collections POST');
  }
}
