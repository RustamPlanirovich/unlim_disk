/**
 * How the WebDAV bridge splits an upload — the same layout the browser client
 * uses (src/contexts/UploadContext.tsx), so a file uploaded through Finder ends
 * up stored exactly like one uploaded from the page.
 *
 * The app accepts at most 450 MB per request (proxyClientMaxBodySize), and
 * Telegram at most 2 GB per message. The bridge used to send every file as one
 * request, so anything above 450 MB could not be uploaded at all; past the
 * direct-upload size it now sends chunks well below both limits and asks the
 * app to stitch them into one logical file.
 */

/** Up to this size a file goes up in one request — the browser's threshold. */
export const DIRECT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

const DEFAULT_CHUNK_SIZE_MB = 128;
const MIN_CHUNK_SIZE_MB = 16;
const MAX_CHUNK_SIZE_MB = 384;

/**
 * Chunk size in bytes, from the same NEXT_PUBLIC_UPLOAD_CHUNK_SIZE_MB setting
 * and with the same bounds as the browser. The upper bound keeps every chunk
 * request under the 450 MB body limit.
 */
export function getUploadChunkSize(rawValue: string | undefined = process.env['NEXT_PUBLIC_UPLOAD_CHUNK_SIZE_MB']): number {
  const parsed = rawValue !== undefined && rawValue !== '' ? Number(rawValue) : DEFAULT_CHUNK_SIZE_MB;
  const mb = Number.isFinite(parsed)
    ? Math.max(MIN_CHUNK_SIZE_MB, Math.min(MAX_CHUNK_SIZE_MB, Math.floor(parsed)))
    : DEFAULT_CHUNK_SIZE_MB;
  return mb * 1024 * 1024;
}

export interface ChunkRange {
  index: number;
  /** First byte, inclusive. */
  start: number;
  /** Last byte, exclusive. */
  end: number;
}

/** The byte ranges of a `size`-byte file cut into `chunkSize` pieces. */
export function planChunks(size: number, chunkSize: number): ChunkRange[] {
  if (!Number.isInteger(size) || size <= 0) return [];
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) throw new Error(`Invalid chunk size ${chunkSize}`);
  const total = Math.ceil(size / chunkSize);
  const ranges: ChunkRange[] = [];
  for (let index = 0; index < total; index++) {
    const start = index * chunkSize;
    ranges.push({ index, start, end: Math.min(start + chunkSize, size) });
  }
  return ranges;
}
