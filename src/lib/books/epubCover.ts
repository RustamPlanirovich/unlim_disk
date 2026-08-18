/**
 * Finds and reads an EPUB's cover image using range reads, so pulling a
 * thumbnail costs a few kilobytes instead of the whole book.
 *
 * Cover discovery follows the spec rather than guessing from file names: most
 * books point at the cover through the OPF manifest, and the image itself is
 * routinely called something like `image001.jpg`, which no name-based rule can
 * recognise.
 */
import { readCentralDirectory, readEntry, type RemoteFile, type ZipEntry } from './zipRange';

/** A cover this large is not a thumbnail; refuse rather than buffer it. */
const MAX_COVER_BYTES = 12 * 1024 * 1024;

const IMAGE_EXTENSIONS = /\.(jpe?g|png|gif|webp|svg)$/i;

const IMAGE_MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

/** Fallbacks for books whose manifest says nothing useful. */
const WELL_KNOWN_COVER_PATHS = [
  'cover.jpg', 'cover.jpeg', 'cover.png',
  'OEBPS/cover.jpg', 'OEBPS/cover.jpeg', 'OEBPS/cover.png',
  'OEBPS/images/cover.jpg', 'OEBPS/images/cover.jpeg', 'OEBPS/images/cover.png',
  'OPS/cover.jpg', 'OPS/cover.jpeg', 'OPS/cover.png',
  'OPS/images/cover.jpg', 'OPS/images/cover.jpeg', 'OPS/images/cover.png',
];

export interface EpubCover {
  buffer: Buffer;
  mimeType: string;
  /** Which discovery rule matched; logged so we can see what real books use. */
  via: string;
}

interface ManifestItem {
  id: string;
  href: string;
  mediaType: string;
  properties: string;
}

export interface CoverCandidate {
  entry: ZipEntry;
  mediaType: string;
  /** Which rule found it; surfaced in logs to show what real books rely on. */
  via: string;
}

export async function extractEpubCover(file: RemoteFile): Promise<EpubCover | null> {
  const entries = await readCentralDirectory(file);
  const candidate = await findCover(file, entries);
  if (!candidate) return null;
  return {
    buffer: await readEntry(file, candidate.entry, { maxCompressedBytes: MAX_COVER_BYTES }),
    mimeType: pickMimeType(candidate),
    via: candidate.via,
  };
}

export async function findCover(file: RemoteFile, entries: ZipEntry[]): Promise<CoverCandidate | null> {
  const byName = new Map(entries.map(entry => [entry.name, entry]));

  const opf = await readOpf(file, entries, byName);
  if (opf) {
    const fromManifest = findViaManifest(opf.content, opf.dir, byName);
    if (fromManifest) return fromManifest;
  }

  for (const path of WELL_KNOWN_COVER_PATHS) {
    const entry = byName.get(path);
    if (entry) return { entry, mediaType: '', via: 'well-known-path' };
  }

  const named = entries.find(entry => /cover/i.test(entry.name) && IMAGE_EXTENSIONS.test(entry.name));
  return named ? { entry: named, mediaType: '', via: 'name-match' } : null;
}

/**
 * Tries the manifest rules in the order real books use them: EPUB 3's
 * `cover-image` property, EPUB 2's `<meta name="cover">` pointer, the guide
 * reference, and only then a name-shaped guess inside the manifest.
 */
function findViaManifest(
  opf: string,
  opfDir: string,
  byName: Map<string, ZipEntry>,
): CoverCandidate | null {
  const items = parseManifestItems(opf);
  const resolve = (item: ManifestItem | undefined, via: string): CoverCandidate | null => {
    if (!item || item.href === '') return null;
    const entry = byName.get(resolveZipPath(opfDir, item.href));
    return entry ? { entry, mediaType: item.mediaType, via } : null;
  };

  const byProperty = resolve(
    items.find(item => /(^|\s)cover-image(\s|$)/i.test(item.properties)),
    'opf-properties',
  );
  if (byProperty) return byProperty;

  const metaId = attributeOf(opf.match(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*>/i)?.[0] ?? '', 'content');
  if (metaId !== '') {
    const byMeta = resolve(items.find(item => item.id === metaId), 'opf-meta-cover');
    if (byMeta) return byMeta;
  }

  const guideHref = attributeOf(
    opf.match(/<reference\b[^>]*\btype\s*=\s*["']cover["'][^>]*>/i)?.[0] ?? '',
    'href',
  );
  if (guideHref !== '' && IMAGE_EXTENSIONS.test(guideHref)) {
    const entry = byName.get(resolveZipPath(opfDir, guideHref));
    if (entry) return { entry, mediaType: '', via: 'opf-guide' };
  }

  return resolve(
    items.find(item => /cover/i.test(item.href) && IMAGE_EXTENSIONS.test(item.href)),
    'opf-href-match',
  );
}

/** Locates and reads the package document, consulting container.xml only if needed. */
async function readOpf(
  file: RemoteFile,
  entries: ZipEntry[],
  byName: Map<string, ZipEntry>,
): Promise<{ content: string; dir: string } | null> {
  const opfEntries = entries.filter(entry => entry.name.toLowerCase().endsWith('.opf'));

  let target = opfEntries.length === 1 ? opfEntries[0] : undefined;
  if (!target) {
    const container = byName.get('META-INF/container.xml');
    if (container) {
      const fullPath = await readText(file, container)
        .then(xml => attributeOf(xml.match(/<rootfile\b[^>]*>/i)?.[0] ?? '', 'full-path'))
        .catch(() => '');
      if (fullPath !== '') target = byName.get(resolveZipPath('', fullPath));
    }
    target ??= opfEntries[0];
  }
  if (!target) return null;

  const content = await readText(file, target).catch(() => '');
  if (content === '') return null;
  return { content, dir: target.name.substring(0, target.name.lastIndexOf('/') + 1) };
}

async function readText(file: RemoteFile, entry: ZipEntry): Promise<string> {
  return (await readEntry(file, entry)).toString('utf-8');
}

function parseManifestItems(opf: string): ManifestItem[] {
  return Array.from(opf.matchAll(/<item\b[^>]*>/gi)).map(match => ({
    id: attributeOf(match[0], 'id'),
    href: attributeOf(match[0], 'href'),
    mediaType: attributeOf(match[0], 'media-type'),
    properties: attributeOf(match[0], 'properties'),
  }));
}

/** Reads one attribute out of a raw tag, tolerating either quote style. */
function attributeOf(tag: string, name: string): string {
  if (tag === '') return '';
  const pattern = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
  const match = tag.match(pattern);
  return match?.[2] ?? match?.[3] ?? '';
}

/** Joins an OPF-relative href onto its directory, honouring `..` segments. */
export function resolveZipPath(baseDir: string, href: string): string {
  const cleaned = decodeUriComponentSafe(href.split('#')[0] ?? '');
  const segments: string[] = [];
  for (const segment of `${baseDir}${cleaned}`.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  return segments.join('/');
}

function pickMimeType(candidate: CoverCandidate): string {
  if (candidate.mediaType.startsWith('image/')) return candidate.mediaType;
  return imageMimeType(candidate.entry.name);
}

export function imageMimeType(name: string): string {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_MIME_TYPES[extension] ?? 'image/jpeg';
}

function decodeUriComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
