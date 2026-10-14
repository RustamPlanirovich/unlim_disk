/**
 * On-disk cache for extracted book covers.
 *
 * Producing one cover costs several sequential Telegram round trips, and the
 * grid re-requests the same cover whenever a card scrolls back into view, so
 * without this every repeat view pays the full price again. Misses are cached
 * too: a book with no cover is just as expensive to determine a second time.
 */
import fs from 'fs';
import path from 'path';
import { dataPath } from '@/lib/paths';
import { createLogger } from '@/lib/logger';
import { processSingleton } from '@/lib/core/processSingleton';

const logger = createLogger('cover-cache');

const CACHE_DIR = dataPath('cover-cache');
/** Covers run ~250 KB, so this holds several thousand of them. */
const MAX_CACHE_BYTES = readPositiveInt('BOOK_COVER_CACHE_MB', 2048) * 1024 * 1024;
/** Checking the whole directory on every write would cost more than it saves. */
const PRUNE_EVERY_WRITES = 200;

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const MISS_SUFFIX = '.miss';

export interface CachedCover {
  buffer: Buffer;
  mimeType: string;
}

/** Concurrent requests for the same cover share one extraction. */
const inFlight = processSingleton('coverInFlight', () => new Map<string, Promise<CachedCover | null>>());
let writesSincePrune = 0;

/**
 * Returns the cover for `key`, producing it via `produce` only when it is
 * neither cached nor already being produced by another request.
 */
export async function withCoverCache(
  key: string,
  produce: () => Promise<CachedCover | null>,
): Promise<{ cover: CachedCover | null; hit: boolean }> {
  const cached = readFromDisk(key);
  if (cached !== undefined) return { cover: cached, hit: true };

  const pending = inFlight.get(key);
  if (pending) return { cover: await pending, hit: true };

  const task = produce()
    .then(cover => {
      writeToDisk(key, cover);
      return cover;
    })
    .finally(() => inFlight.delete(key));

  inFlight.set(key, task);
  return { cover: await task, hit: false };
}

export function coverCacheKey(groupId: string, id: number): string {
  return `${groupId.replace(/[^\w-]/g, '')}_${id}`;
}

/**
 * True when this cover has already been resolved, image or confirmed absence.
 * Only stats the filesystem — the warm-up pass calls this tens of thousands of
 * times and must not read image bytes to answer it.
 */
export function hasCachedCover(key: string): boolean {
  return locate(key) !== undefined;
}

/** Finds the cache entry for a key without reading its contents. */
function locate(key: string): { file: string; mimeType: string } | 'miss' | undefined {
  try {
    if (fs.existsSync(path.join(CACHE_DIR, `${key}${MISS_SUFFIX}`))) return 'miss';
    for (const [extension, mimeType] of Object.entries(MIME_BY_EXTENSION)) {
      const file = path.join(CACHE_DIR, `${key}.${extension}`);
      if (fs.existsSync(file)) return { file, mimeType };
    }
  } catch (error) {
    logger.warn('Cover cache lookup failed', { key, message: describe(error) });
  }
  return undefined;
}

/** `undefined` means "not cached"; `null` means "cached as having no cover". */
function readFromDisk(key: string): CachedCover | null | undefined {
  const found = locate(key);
  if (found === undefined) return undefined;
  if (found === 'miss') return null;
  try {
    return { buffer: fs.readFileSync(found.file), mimeType: found.mimeType };
  } catch (error) {
    logger.warn('Cover cache read failed', { key, message: describe(error) });
    return undefined;
  }
}

function writeToDisk(key: string, cover: CachedCover | null): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const target = cover
      ? path.join(CACHE_DIR, `${key}.${EXTENSION_BY_MIME[cover.mimeType] ?? 'jpg'}`)
      : path.join(CACHE_DIR, `${key}${MISS_SUFFIX}`);

    // Write then rename so a crash mid-write cannot leave a truncated image
    // that would then be served from cache forever.
    const temporary = `${target}.tmp${process.pid}`;
    fs.writeFileSync(temporary, cover ? cover.buffer : Buffer.alloc(0));
    fs.renameSync(temporary, target);

    writesSincePrune += 1;
    if (writesSincePrune >= PRUNE_EVERY_WRITES) {
      writesSincePrune = 0;
      prune();
    }
  } catch (error) {
    logger.warn('Cover cache write failed', { key, message: describe(error) });
  }
}

/** Drops the least recently modified entries until the cache fits its budget. */
function prune(): void {
  try {
    const entries = fs.readdirSync(CACHE_DIR)
      .map(name => {
        const file = path.join(CACHE_DIR, name);
        try {
          const stat = fs.statSync(file);
          return { file, size: stat.size, mtimeMs: stat.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((entry): entry is { file: string; size: number; mtimeMs: number } => entry !== null);

    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total <= MAX_CACHE_BYTES) return;

    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let removed = 0;
    for (const entry of entries) {
      if (total <= MAX_CACHE_BYTES) break;
      try {
        fs.unlinkSync(entry.file);
        total -= entry.size;
        removed += 1;
      } catch {
        // Another process may have removed it already; keep going.
      }
    }
    logger.info('Cover cache pruned', { removed, totalMb: Math.round(total / 1024 / 1024) });
  } catch (error) {
    logger.warn('Cover cache prune failed', { message: describe(error) });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readPositiveInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}
