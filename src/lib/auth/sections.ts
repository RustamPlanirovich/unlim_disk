/**
 * Which navigation sections a plain user may open.
 *
 * Path-level permissions (`allowed_paths`) decide *which files* someone sees;
 * this decides *which tabs* they get at all. The two are independent: a user
 * granted only the library still has their file ACL applied inside it.
 *
 * Admin-only areas (backup, settings, trash, AI analytics) are deliberately not
 * listed — they are not grantable, and stay gated on the role alone.
 */
export type SectionId = 'drive' | 'books' | 'favorites' | 'personal';

export interface SectionDef {
  id: SectionId;
  label: string;
  path: string;
}

export const USER_SECTIONS: readonly SectionDef[] = [
  { id: 'drive', label: 'Мой диск', path: '/' },
  { id: 'books', label: 'Библиотека', path: '/books' },
  { id: 'favorites', label: 'Избранное', path: '/favorites' },
  { id: 'personal', label: 'Мои файлы', path: '/my' },
] as const;

const SECTION_IDS = USER_SECTIONS.map(s => s.id);

/**
 * What a user gets when the admin has not chosen anything for them — the
 * library and their favourites, but not the raw drive.
 *
 * `personal` is deliberately absent. Personal storage commits a slice of a
 * group's capacity the moment it is first used, so it is granted rather than
 * assumed: an install that never wanted it should not start handing out 100 GiB
 * to every account that logs in.
 */
export const DEFAULT_USER_SECTIONS: readonly SectionId[] = ['books', 'favorites'] as const;

function isSectionId(value: string): value is SectionId {
  return (SECTION_IDS as string[]).includes(value);
}

/**
 * Parses the stored comma-separated column. A blank value means "not
 * configured" and yields the default set, so existing rows keep working
 * without a data migration.
 */
export function parseSections(raw: string | null | undefined): SectionId[] {
  if (!raw || !raw.trim()) return [...DEFAULT_USER_SECTIONS];

  const parsed = raw
    .split(',')
    .map(part => part.trim())
    .filter(isSectionId);

  // An explicitly emptied set is honoured as "no sections", but a value that
  // survived nothing but junk falls back rather than locking the user out.
  return parsed.length > 0 || raw.trim() === '-' ? parsed : [...DEFAULT_USER_SECTIONS];
}

/** Serialises for storage. The empty set is stored as '-' to stay distinct from "not configured". */
export function serializeSections(ids: readonly string[]): string {
  const clean = ids.map(id => String(id).trim()).filter(isSectionId);
  return clean.length > 0 ? clean.join(',') : '-';
}

export function isSectionAllowed(section: SectionId, raw: string | null | undefined): boolean {
  return parseSections(raw).includes(section);
}

/** Maps a pathname onto the section that owns it, or null when it belongs to none. */
export function sectionForPath(pathname: string): SectionId | null {
  if (pathname === '/') return 'drive';
  if (pathname === '/books' || pathname.startsWith('/books/')) return 'books';
  if (pathname === '/favorites' || pathname.startsWith('/favorites/')) return 'favorites';
  if (pathname === '/my' || pathname.startsWith('/my/')) return 'personal';
  return null;
}

/** Where to send a user who opened a section they do not have. */
export function firstAllowedSectionPath(raw: string | null | undefined): string | null {
  const allowed = parseSections(raw);
  const match = USER_SECTIONS.find(section => allowed.includes(section.id));
  return match ? match.path : null;
}
