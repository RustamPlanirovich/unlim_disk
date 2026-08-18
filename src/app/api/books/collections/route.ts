import { NextResponse, type NextRequest } from 'next/server';
import { canAccessItem, canUseSection, getAccessProfile, type AccessProfile } from '@/lib/auth/access';
import { getItemById } from '@/lib/diskIndex/db';
import { ensureDiskIndexReady } from '@/lib/diskIndex/storage';
import { getActiveGroupId } from '@/lib/groups/storage';
import { handleApiError } from '@/lib/api-error';
import {
  loadBookRecommendations,
  type SavedBookRecommendation,
  type SavedRecommendedBook,
} from '@/lib/books/recommendationStorage';
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES, type BookItem } from '@/lib/books/types';
import type { DiskIndexItem } from '@/lib/diskIndex/types';

export const dynamic = 'force-dynamic';

/**
 * Read-only view of the collections an admin builds on /books/analytics.
 *
 * The analytics endpoints stay admin-only: they expose the search index, the
 * worker, the prompts and the LLM budget. A plain user only needs the finished
 * result, so this route hands back exactly that — the text of a collection plus
 * the books behind it, already resolved and filtered through the caller's file
 * ACL, so the page never has to pull the whole disk index to render a title.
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
}

function asBookItem(item: DiskIndexItem | null): BookItem | null {
  if (!item || item.type !== 'file') return null;
  if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return item as BookItem;
  const ext = item.filename.split('.').pop()?.toLowerCase();
  return ext && BOOK_EXTENSIONS.includes(ext) ? item as BookItem : null;
}

/** Resolves one saved entry, dropping books this caller may not see. */
function resolveBook(profile: AccessProfile, groupId: string, entry: SavedRecommendedBook): CollectionBook | null {
  // A book the AI rejected is bookkeeping for the admin, not part of the result.
  if (entry.aiStatus === 'rejected') return null;

  const item = getItemById(groupId, entry.bookId);
  if (!item || !canAccessItem(profile, item)) return null;
  const book = asBookItem(item);
  if (!book) return null;

  const resolved: CollectionBook = {
    bookId: entry.bookId,
    priority: entry.priority,
    keyQuestions: entry.keyQuestions,
    book,
  };
  if (entry.section) resolved.section = entry.section;
  if (entry.why) resolved.why = entry.why;
  if (entry.useFor) resolved.useFor = entry.useFor;
  if (entry.checkYourself) resolved.checkYourself = entry.checkYourself;
  return resolved;
}

function toCollection(profile: AccessProfile, groupId: string, saved: SavedBookRecommendation): Collection | null {
  const books = saved.books
    .map(entry => resolveBook(profile, groupId, entry))
    .filter((entry): entry is CollectionBook => entry !== null)
    .sort((a, b) => a.priority - b.priority);

  // Nothing left to read: either the files are gone or none of them are the
  // caller's to open. Either way the collection is noise on their screen.
  if (books.length === 0) return null;

  const visibleIds = new Set(books.map(entry => entry.bookId));
  const collection: Collection = {
    id: saved.id,
    title: saved.title || 'Подборка книг',
    topic: saved.topic,
    reasons: saved.reasons,
    learningPath: saved.learningPath,
    practiceTasks: saved.practiceTasks,
    selfCheck: saved.selfCheck,
    books,
    createdAt: saved.createdAt,
    updatedAt: saved.updatedAt,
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

export async function GET(req: NextRequest) {
  try {
    const profile = await getAccessProfile(req);
    if (!profile) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!canUseSection(profile, 'books')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const groupId = getActiveGroupId();
    await ensureDiskIndexReady(groupId);

    const collections = loadBookRecommendations(groupId)
      .map(saved => toCollection(profile, groupId, saved))
      .filter((collection): collection is Collection => collection !== null);

    return NextResponse.json({ collections }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return handleApiError(error, 'books collections GET');
  }
}
