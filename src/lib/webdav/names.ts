/**
 * Path parsing and name resolution for the WebDAV bridge (src/scripts/webdav.ts).
 *
 * Kept free of I/O so the rules can be checked on their own. Three of them
 * fixed real failures:
 *
 *  - A request path is percent-decoded exactly once, per segment. The server
 *    used to decode the whole URL and then decode each name again, so a file
 *    called "100% done.txt" threw URIError (an unhandled rejection that took
 *    the process down) and "a%2541" silently resolved to "a%41"'s neighbour.
 *    Decoding per segment also keeps an encoded "%2F" from turning into a path
 *    separator.
 *  - Names are compared, and new names created, in Unicode NFC. macOS clients
 *    send decomposed (NFD) names, so "й" typed in Finder never matched the "й"
 *    stored by the browser, and every Finder upload created a second spelling.
 *  - A folder may hold several items with the same name; the newest one (then
 *    the highest id) is the one WebDAV shows, reads, moves and deletes. Taking
 *    "the first match" depended on listing order and could pick a different
 *    file for GET than for DELETE.
 */

export interface DavPath {
  /** Decoded, NFC-normalised segments; empty for the root. */
  segments: string[];
  /** Absolute path, "/" for the root. */
  path: string;
  /** Last segment; null for the root. */
  name: string | null;
  /** Folder holding `name`; "/" for the root's children (and the root). */
  parentPath: string;
  /** The client named a collection explicitly ("/a/b/"). */
  trailingSlash: boolean;
}

/** Unicode NFC — the one spelling names are compared and created in. */
export function normalizeName(name: string): string {
  return name.normalize('NFC');
}

/**
 * Parses a request target or a Destination header into decoded segments.
 *
 * Accepts an origin-form path ("/a/b%20c") or an absolute URL
 * ("http://host:1900/a/b"); the scheme and authority are cut off by hand
 * rather than through `new URL`, which would turn a literal backslash in a name
 * into a separator and resolve "..". Query and fragment are ignored.
 *
 * Returns null for a malformed escape, for "." / ".." segments and for a
 * segment that decodes to something containing "/" or NUL — none of which can
 * name an item, and all of which the caller answers with 400.
 */
export function parseDavPath(raw: string): DavPath | null {
  const withoutOrigin = raw.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
  const end = withoutOrigin.search(/[?#]/);
  const pathname = end === -1 ? withoutOrigin : withoutOrigin.slice(0, end);
  if (pathname !== '' && !pathname.startsWith('/')) return null;

  const segments: string[] = [];
  for (const rawSegment of pathname.split('/')) {
    if (rawSegment === '') continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    decoded = normalizeName(decoded);
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\0')) return null;
    segments.push(decoded);
  }

  const name = segments.length > 0 ? (segments[segments.length - 1] ?? null) : null;
  return {
    segments,
    path: joinSegments(segments),
    name,
    parentPath: joinSegments(segments.slice(0, -1)),
    trailingSlash: pathname.length > 1 && pathname.endsWith('/'),
  };
}

/** "/" + segments, or "/" for none. */
export function joinSegments(segments: readonly string[]): string {
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

/** The href of an item in a multistatus answer: every segment percent-encoded. */
export function encodeHref(segments: readonly string[], isCollection: boolean): string {
  if (segments.length === 0) return '/';
  return `/${segments.map(encodeURIComponent).join('/')}${isCollection ? '/' : ''}`;
}

/**
 * Files macOS scatters over every volume it touches. Never stored: PUTs of
 * them are acknowledged and dropped, lookups of them answer 404, listings skip
 * them.
 */
export function isJunkName(name: string): boolean {
  return name === '.DS_Store'
    || name.startsWith('._')
    || name === '.Trash'
    || name === '.Trashes'
    || name === '.ql_disablethumbnails'
    || name === '.ql_disablecache'
    || name === '.hidden'
    || name === '.Spotlight-V100'
    || name === '.fseventsd'
    || name === 'Icon\r';
}

/** The fields of a listing item that name resolution looks at. */
export interface NamedItem {
  id: number;
  type: 'file' | 'folder';
  name?: string | undefined;
  filename?: string | undefined;
  date?: number | undefined;
}

/** The name an item is shown under: a folder's `name`, a file's `filename`. */
export function itemName(item: NamedItem): string {
  return (item.type === 'folder' ? item.name : item.filename) ?? '';
}

/** Newest first, then the highest id — a total order, so the pick is stable. */
export function compareNewestFirst(a: NamedItem, b: NamedItem): number {
  const byDate = (b.date ?? 0) - (a.date ?? 0);
  return byDate !== 0 ? byDate : b.id - a.id;
}

/** Every item of `kind` called `name` (NFC-compared), newest first. */
export function findAllByName<T extends NamedItem>(items: readonly T[], name: string, kind: 'file' | 'folder'): T[] {
  const wanted = normalizeName(name);
  return items
    .filter(item => item.type === kind && normalizeName(itemName(item)) === wanted)
    .sort(compareNewestFirst);
}

/**
 * The item a WebDAV path segment refers to.
 *
 * A trailing slash asks for a collection, so only folders qualify. Otherwise a
 * file wins over a folder of the same name — the listing shows the folder with
 * a trailing slash, which is how a client asks for it — and among several the
 * newest is taken (see compareNewestFirst).
 */
export function pickByName<T extends NamedItem>(items: readonly T[], name: string, collectionOnly: boolean): T | null {
  if (!collectionOnly) {
    const file = findAllByName(items, name, 'file')[0];
    if (file !== undefined) return file;
  }
  return findAllByName(items, name, 'folder')[0] ?? null;
}

/**
 * One entry per (kind, name): the one pickByName would resolve that name to.
 *
 * Without it a folder holding three "report.pdf" files listed three entries
 * with one href, and the client showed whichever it parsed last while GET
 * served another. Items without a name, and junk names, are left out.
 */
export function visibleItems<T extends NamedItem>(items: readonly T[]): T[] {
  const winners = new Map<string, T>();
  for (const item of items) {
    const name = itemName(item);
    if (name === '' || isJunkName(name)) continue;
    const key = `${item.type}\0${normalizeName(name)}`;
    const current = winners.get(key);
    if (current === undefined || compareNewestFirst(item, current) < 0) winners.set(key, item);
  }
  return [...winners.values()];
}
