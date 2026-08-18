/**
 * Loads an EPUB cover out of Telegram. Shared by the HTTP route and the
 * background warm-up job so both produce byte-identical cache entries.
 */
import sharp from 'sharp';
import { createLogger } from '@/lib/logger';
import { openRemoteBook } from './zipRange';
import { extractEpubCover, type EpubCover } from './epubCover';

const logger = createLogger('cover-service');

/** The grid's tallest cover slot is 320 px, so this still looks sharp at 2x. */
const THUMBNAIL_MAX_PX = 640;
const THUMBNAIL_QUALITY = 80;

// libvips defaults to one thread per core and keeps its own file/memory cache.
// Neither is wanted here: covers are small, several are processed in parallel,
// and the process runs under a hard memory ceiling.
sharp.concurrency(2);
sharp.cache(false);

export async function loadEpubCover(groupId: string, targetIds: number[]): Promise<EpubCover | null> {
  const book = await openRemoteBook(groupId, targetIds);
  if (!book) return null;
  const cover = await extractEpubCover(book);
  return cover ? toThumbnail(cover) : null;
}

/**
 * Shrinks a cover to what the grid actually displays. Books ship covers around
 * 250 KB, which is ~8x more than a thumbnail needs, and that cost is paid on
 * every cache entry and every transfer to the browser.
 */
async function toThumbnail(cover: EpubCover): Promise<EpubCover> {
  try {
    const buffer = await sharp(cover.buffer)
      .resize({ width: THUMBNAIL_MAX_PX, height: THUMBNAIL_MAX_PX, fit: 'inside', withoutEnlargement: true })
      // Covers with transparency would otherwise composite onto black.
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: THUMBNAIL_QUALITY, mozjpeg: true })
      .toBuffer();

    // Re-encoding can enlarge an already-tiny image; keep whichever is smaller.
    if (buffer.length >= cover.buffer.length) return cover;
    return { buffer, mimeType: 'image/jpeg', via: cover.via };
  } catch (error) {
    // An unusual image format is no reason to lose the cover entirely.
    logger.warn('Thumbnail failed, serving original', {
      message: error instanceof Error ? error.message : String(error),
    });
    return cover;
  }
}

