/**
 * Loads a book cover out of Telegram. Shared by the HTTP route and the
 * background warm-up job so both produce byte-identical cache entries.
 */
import sharp from 'sharp';
import { createLogger } from '@/lib/logger';
import { openRemoteBook } from './zipRange';
import { extractEpubCover, type EpubCover } from './epubCover';
import { renderDjvuFirstPage, renderPdfFirstPage } from './pageRaster';
import { downloadBookSample, MAX_STRUCTURED_SAMPLE_BYTES } from './textExtractor';

const logger = createLogger('cover-service');

/** The grid's tallest cover slot is 320 px, so this still looks sharp at 2x. */
const THUMBNAIL_MAX_PX = 640;
const THUMBNAIL_QUALITY = 80;

// libvips defaults to one thread per core and keeps its own file/memory cache.
// Neither is wanted here: covers are small, several are processed in parallel,
// and the process runs under a hard memory ceiling.
sharp.concurrency(2);
sharp.cache(false);

/** Formats a cover can be produced for at all. */
const COVER_EXTENSIONS = new Set(['epub', 'pdf', 'djvu', 'djv']);

/**
 * A PDF larger than this does not get a cover. Nothing breaks on a 300 MB scan
 * — it is just not worth the download when the result is a 30 KB thumbnail.
 */
const MAX_PDF_COVER_BYTES = 128 * 1024 * 1024;

/**
 * How much of the file each format needs before its first page can be decoded.
 *
 * A DjVu page is reached through a directory at the start of the document, so a
 * few megabytes are usually enough, and a whole disk of scans is not worth
 * pulling in full to find that out — a second, larger attempt covers the rest.
 * A PDF has its cross-reference table at the *end*, and poppler turns a prefix
 * down flat, so there is nothing to gain by asking for less than the file.
 */
const SAMPLE_STEPS: Record<string, readonly number[]> = {
  djvu: [4 * 1024 * 1024, MAX_STRUCTURED_SAMPLE_BYTES],
  pdf: [MAX_PDF_COVER_BYTES],
};

export function canHaveCover(extension: string): boolean {
  return COVER_EXTENSIONS.has(extension);
}

/**
 * The cover for a book of any supported format. EPUB has one inside the file;
 * PDF and DjVu get a picture of their first page instead.
 */
export async function loadBookCover(
  groupId: string,
  targetIds: number[],
  extension: string,
  sizeBytes?: number | null,
): Promise<EpubCover | null> {
  if (extension === 'epub') return loadEpubCover(groupId, targetIds);
  if (extension === 'pdf' || extension === 'djvu' || extension === 'djv') {
    // The size is known from the index, so an oversized PDF is skipped before
    // its first byte is downloaded rather than after 128 MB of it.
    if (extension === 'pdf' && typeof sizeBytes === 'number' && sizeBytes > MAX_PDF_COVER_BYTES) {
      logger.info('PDF too large for a cover', { bytes: sizeBytes });
      return null;
    }
    return loadFirstPageCover(groupId, targetIds, extension);
  }
  return null;
}

export async function loadEpubCover(groupId: string, targetIds: number[]): Promise<EpubCover | null> {
  const book = await openRemoteBook(groupId, targetIds);
  if (!book) return null;
  const cover = await extractEpubCover(book);
  return cover ? toThumbnail(cover) : null;
}

async function loadFirstPageCover(
  groupId: string,
  targetIds: number[],
  extension: string,
): Promise<EpubCover | null> {
  // The first message id only: a chunked upload is split in order, so the start
  // of the file is the start of the first part.
  const first = targetIds[0];
  if (first === undefined) return null;

  const steps = SAMPLE_STEPS[extension === 'djv' ? 'djvu' : extension] ?? [];
  for (const [step, maxBytes] of steps.entries()) {
    const sample = await downloadBookSample(groupId, first, maxBytes);
    if (sample.length === 0) return null;

    const page = extension === 'pdf'
      ? await renderPdfFirstPage(sample)
      : await renderDjvuFirstPage(sample);
    if (page) return toJpegThumbnail(page.buffer, `${extension}-page-1`);

    // A sample shorter than the cap is the whole book: a larger one would be
    // the same bytes again, so there is nothing left to retry with.
    if (sample.length < maxBytes) return null;
    if (step === steps.length - 1) {
      logger.info('First page did not render', { extension, bytes: sample.length });
    }
  }
  return null;
}

/**
 * A rendered page is always re-encoded, unlike an EPUB cover: the raster comes
 * out as PNG or — from ddjvu — as TIFF, which no browser displays.
 */
async function toJpegThumbnail(buffer: Buffer, via: string): Promise<EpubCover | null> {
  try {
    const jpeg = await sharp(buffer)
      .resize({ width: THUMBNAIL_MAX_PX, height: THUMBNAIL_MAX_PX, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: THUMBNAIL_QUALITY, mozjpeg: true })
      .toBuffer();
    return { buffer: jpeg, mimeType: 'image/jpeg', via };
  } catch (error) {
    logger.warn('Rendered page could not be encoded', { via, message: error instanceof Error ? error.message : String(error) });
    return null;
  }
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

