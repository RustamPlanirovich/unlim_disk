/**
 * Reads selected entries out of a remote ZIP (EPUB) without downloading it.
 *
 * A ZIP's index lives at the *end* of the file, so the previous approach —
 * downloading a fixed head of the file and handing it to JSZip — could never
 * work for anything larger than that head: JSZip fails with "can't find end of
 * central directory". Here we read the tail, parse the central directory, and
 * then range-read only the few entries we actually want, so bandwidth is
 * proportional to the text extracted rather than to the book's size.
 */
import bigInt from 'big-integer';
import { inflateRawSync } from 'zlib';
import type { Api } from 'telegram';
import { getTelegramClient } from '@/lib/telegram/client';
import { createLogger } from '@/lib/logger';
import { PERMANENT_PREFIX } from './permanentError';

export { PERMANENT_PREFIX } from './permanentError';

const logger = createLogger('zip-range');

/** Only unusually slow steps are logged; the normal ones are a per-file flood. */
const SLOW_STEP_MS = 10_000;

async function timed<T>(step: string, meta: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  try {
    return await run();
  } finally {
    const ms = Date.now() - startedAt;
    if (ms >= SLOW_STEP_MS) logger.info('Slow Telegram step', { step, ms, ...meta });
  }
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const EOCD_MIN_SIZE = 22;
const CENTRAL_FIXED_SIZE = 46;
const LOCAL_FIXED_SIZE = 30;

/** EOCD is at most 22 bytes plus a 64 KB comment, so this tail always contains it. */
const TAIL_PROBE_BYTES = 66 * 1024;
/** Slack for the local header's extra field, which may differ from the central one. */
const LOCAL_HEADER_SLACK = 4 * 1024;
/** A single chapter larger than this is pathological; skip rather than pay for it. */
const MAX_ENTRY_COMPRESSED_BYTES = 4 * 1024 * 1024;
/** Must divide 1 MiB and be a multiple of 4096 (Telegram's upload.getFile rule). */
const REQUEST_SIZE = 128 * 1024;

export interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
  encrypted: boolean;
}

/**
 * A file we can issue range reads against. Keeping this an interface rather
 * than a Telegram handle lets the ZIP parsing be exercised against a local
 * buffer, which is the only practical way to test it.
 */
export interface RemoteFile {
  size: number;
  read(offset: number, length: number): Promise<Buffer>;
}

/**
 * Opens a book as one contiguous file, joining the parts of a chunked upload.
 * Reading only the first part yields a truncated archive whose index is missing.
 */
export async function openRemoteBook(groupId: string, messageIds: number[]): Promise<RemoteFile | null> {
  if (messageIds.length === 0) return null;
  const client = await getTelegramClient();
  const messages = await timed('getMessages', { count: messageIds.length }, () => client.getMessages(groupId, { ids: messageIds }));
  const byId = new Map<number, Api.Message>();
  for (const message of messages) if (message) byId.set(message.id, message);

  const parts: RemoteFile[] = [];
  for (const messageId of messageIds) {
    const message = byId.get(messageId);
    if (!message?.media) continue;
    const size = readMediaSize(message);
    if (size <= 0) continue;
    parts.push(telegramFile(message.media, size, () => refreshMessageMedia(groupId, messageId)));
  }
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : multiPartFile(parts);
}

/** Asks Telegram for the message again, to renew an expired file reference. */
async function refreshMessageMedia(groupId: string, messageId: number): Promise<Api.TypeMessageMedia | null> {
  const client = await getTelegramClient();
  const messages = await client.getMessages(groupId, { ids: [messageId] });
  return messages[0]?.media ?? null;
}

/**
 * gramJS aligns the underlying request and strips the leading slack itself, so
 * arbitrary offsets are safe here.
 */
export function telegramFile(
  media: Api.TypeMessageMedia,
  size: number,
  refreshMedia?: () => Promise<Api.TypeMessageMedia | null>,
): RemoteFile {
  let current = media;
  return {
    size,
    async read(offset: number, length: number): Promise<Buffer> {
      const { start, want } = clampRange(size, offset, length);
      if (want === 0) return Buffer.alloc(0);

      try {
        return await timed('read', { start, want }, () => downloadRange(current, start, want));
      } catch (error) {
        // Telegram hands out file references with a life of their own, and a
        // batch that takes minutes will outlive some of them. The bytes have
        // not moved — only the handle has to be asked for again.
        if (!refreshMedia || !isFileReferenceExpired(error)) throw error;
        const renewed = await refreshMedia();
        if (!renewed) throw error;
        current = renewed;
        return downloadRange(current, start, want);
      }
    },
  };
}

async function downloadRange(media: Api.TypeMessageMedia, start: number, want: number): Promise<Buffer> {
  const client = await getTelegramClient();
  const chunks: Buffer[] = [];
  let total = 0;
  const iterator = client.iterDownload({
    file: media,
    offset: bigInt(start),
    requestSize: REQUEST_SIZE,
    limit: Math.ceil(want / REQUEST_SIZE) + 1,
  });
  for await (const chunk of iterator) {
    chunks.push(Buffer.from(chunk));
    total += chunk.length;
    if (total >= want) break;
  }
  return Buffer.concat(chunks, Math.min(total, want));
}

function isFileReferenceExpired(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('FILE_REFERENCE_EXPIRED');
}

/**
 * Presents a file split across several Telegram messages as one contiguous
 * file. Uploads above the per-message size limit are stored this way, and a
 * ZIP read against only the first part sees a truncated archive.
 */
export function multiPartFile(parts: RemoteFile[]): RemoteFile {
  const total = parts.reduce((sum, part) => sum + part.size, 0);

  return {
    size: total,
    async read(offset: number, length: number): Promise<Buffer> {
      const { start, want } = clampRange(total, offset, length);
      if (want === 0) return Buffer.alloc(0);

      const collected: Buffer[] = [];
      let cursor = start;
      let remaining = want;
      let partStart = 0;

      for (let index = 0; index < parts.length && remaining > 0; index++) {
        const part = parts[index]!;
        const partEnd = partStart + part.size;
        if (cursor < partEnd) {
          const within = cursor - partStart;
          const piece = await part.read(within, Math.min(remaining, part.size - within));
          if (piece.length === 0) break;
          collected.push(piece);
          cursor += piece.length;
          remaining -= piece.length;
        }
        partStart = partEnd;
      }
      return Buffer.concat(collected);
    },
  };
}

/** Buffer-backed file, used by the zip-range tests. */
export function bufferFile(buffer: Buffer): RemoteFile {
  return {
    size: buffer.length,
    read(offset: number, length: number): Promise<Buffer> {
      const { start, want } = clampRange(buffer.length, offset, length);
      return Promise.resolve(Buffer.from(buffer.subarray(start, start + want)));
    },
  };
}

function clampRange(size: number, offset: number, length: number): { start: number; want: number } {
  const start = Math.max(0, Math.min(offset, size));
  return { start, want: Math.max(0, Math.min(length, size - start)) };
}

/** Locates and parses the central directory, reading only what it needs. */
export async function readCentralDirectory(file: RemoteFile): Promise<ZipEntry[]> {
  const tailLength = Math.min(TAIL_PROBE_BYTES, file.size);
  const tailStart = file.size - tailLength;
  const tail = await file.read(tailStart, tailLength);

  const eocdIndex = findLastSignature(tail, SIG_EOCD, EOCD_MIN_SIZE);
  if (eocdIndex < 0) {
    const head = await file.read(0, 4);
    const context = `size=${file.size}, tailRead=${tail.length}/${tailLength}, head=${head.toString('hex')}`;
    // A short read means the transfer, not the file, was at fault — that can
    // succeed later. A complete read with no index means this simply is not a
    // ZIP, and no number of retries will change that.
    if (tail.length < tailLength) throw new Error(`ZIP: short read (${context})`);
    throw new Error(`${PERMANENT_PREFIX}ZIP: not a zip archive (${context})`);
  }

  let cdOffset = tail.readUInt32LE(eocdIndex + 16);
  let cdSize = tail.readUInt32LE(eocdIndex + 12);

  if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    const zip64 = await readZip64Locator(file, tail, tailStart, eocdIndex);
    cdOffset = zip64.cdOffset;
    cdSize = zip64.cdSize;
  }

  if (cdSize <= 0 || cdOffset < 0 || cdOffset + cdSize > file.size) {
    throw new Error('ZIP: central directory bounds are invalid');
  }

  // The directory usually sits inside the tail we already have; only pay for a
  // second read when it does not.
  const central = cdOffset >= tailStart && cdOffset + cdSize <= tailStart + tail.length
    ? tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize)
    : await file.read(cdOffset, cdSize);

  return parseCentralDirectory(central);
}

/** Range-reads one entry and returns its decompressed bytes. */
export async function readEntry(
  file: RemoteFile,
  entry: ZipEntry,
  options: { maxCompressedBytes?: number } = {},
): Promise<Buffer> {
  const sizeLimit = options.maxCompressedBytes ?? MAX_ENTRY_COMPRESSED_BYTES;
  if (entry.encrypted) throw new Error(`ZIP: entry is encrypted: ${entry.name}`);
  if (entry.compressedSize > sizeLimit) {
    throw new Error(`ZIP: entry too large: ${entry.name}`);
  }

  const optimistic = LOCAL_FIXED_SIZE + entry.name.length + LOCAL_HEADER_SLACK + entry.compressedSize;
  let header = await file.read(entry.localHeaderOffset, optimistic);
  if (header.length < LOCAL_FIXED_SIZE || header.readUInt32LE(0) !== SIG_LOCAL) {
    throw new Error(`ZIP: bad local header for ${entry.name}`);
  }

  const dataStart = LOCAL_FIXED_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28);
  let data = header.subarray(dataStart, dataStart + entry.compressedSize);
  if (data.length < entry.compressedSize) {
    // The local extra field overran our slack; fetch exactly what is missing.
    data = await file.read(entry.localHeaderOffset + dataStart, entry.compressedSize);
  }
  header = Buffer.alloc(0);

  if (entry.compressionMethod === 0) return Buffer.from(data);
  if (entry.compressionMethod === 8) return inflateRawSync(data);
  throw new Error(`ZIP: unsupported compression ${entry.compressionMethod} for ${entry.name}`);
}

async function readZip64Locator(
  file: RemoteFile,
  tail: Buffer,
  tailStart: number,
  eocdIndex: number,
): Promise<{ cdOffset: number; cdSize: number }> {
  const locatorIndex = eocdIndex - 20;
  if (locatorIndex < 0 || tail.readUInt32LE(locatorIndex) !== SIG_EOCD64_LOCATOR) {
    throw new Error('ZIP64: locator not found');
  }
  const recordOffset = toSafeNumber(tail.readBigUInt64LE(locatorIndex + 8));

  const record = recordOffset >= tailStart
    ? tail.subarray(recordOffset - tailStart)
    : await file.read(recordOffset, 56);
  if (record.length < 56 || record.readUInt32LE(0) !== SIG_EOCD64) {
    throw new Error('ZIP64: end of central directory record not found');
  }
  return {
    cdSize: toSafeNumber(record.readBigUInt64LE(40)),
    cdOffset: toSafeNumber(record.readBigUInt64LE(48)),
  };
}

function parseCentralDirectory(central: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let offset = 0;
  while (offset + CENTRAL_FIXED_SIZE <= central.length) {
    if (central.readUInt32LE(offset) !== SIG_CENTRAL) break;

    const flags = central.readUInt16LE(offset + 8);
    const nameLength = central.readUInt16LE(offset + 28);
    const extraLength = central.readUInt16LE(offset + 30);
    const commentLength = central.readUInt16LE(offset + 32);
    const name = central.toString('utf8', offset + CENTRAL_FIXED_SIZE, offset + CENTRAL_FIXED_SIZE + nameLength);

    let compressedSize = central.readUInt32LE(offset + 20);
    let localHeaderOffset = central.readUInt32LE(offset + 42);
    if (compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const extraStart = offset + CENTRAL_FIXED_SIZE + nameLength;
      const patched = readZip64Extra(
        central.subarray(extraStart, extraStart + extraLength),
        central.readUInt32LE(offset + 24) === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff,
      );
      if (patched.compressedSize !== undefined) compressedSize = patched.compressedSize;
      if (patched.localHeaderOffset !== undefined) localHeaderOffset = patched.localHeaderOffset;
    }

    entries.push({
      name,
      compressionMethod: central.readUInt16LE(offset + 10),
      compressedSize,
      localHeaderOffset,
      encrypted: (flags & 0x1) !== 0,
    });

    offset += CENTRAL_FIXED_SIZE + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * ZIP64 extra field (id 0x0001) packs only the fields that overflowed, in a
 * fixed order, so which ones are present depends on the 0xffffffff markers.
 */
function readZip64Extra(
  extra: Buffer,
  hasUncompressed: boolean,
  hasCompressed: boolean,
  hasLocalOffset: boolean,
): { compressedSize?: number; localHeaderOffset?: number } {
  let offset = 0;
  while (offset + 4 <= extra.length) {
    const id = extra.readUInt16LE(offset);
    const size = extra.readUInt16LE(offset + 2);
    const body = extra.subarray(offset + 4, offset + 4 + size);
    if (id === 0x0001) {
      const result: { compressedSize?: number; localHeaderOffset?: number } = {};
      let cursor = hasUncompressed ? 8 : 0;
      if (hasCompressed) {
        if (cursor + 8 > body.length) return result;
        result.compressedSize = toSafeNumber(body.readBigUInt64LE(cursor));
        cursor += 8;
      }
      if (hasLocalOffset) {
        if (cursor + 8 > body.length) return result;
        result.localHeaderOffset = toSafeNumber(body.readBigUInt64LE(cursor));
      }
      return result;
    }
    offset += 4 + size;
  }
  return {};
}

function findLastSignature(buffer: Buffer, signature: number, minTrailing: number): number {
  for (let index = buffer.length - minTrailing; index >= 0; index--) {
    if (buffer.readUInt32LE(index) === signature) return index;
  }
  return -1;
}

function toSafeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP64: offset exceeds safe integer range');
  return Number(value);
}

function readMediaSize(message: unknown): number {
  const document = (message as { document?: { size?: unknown } }).document;
  const raw = document?.size;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'bigint') return Number(raw);
  // gramJS returns big-integer instances for document sizes.
  if (raw !== null && typeof raw === 'object' && 'toJSNumber' in raw) {
    const value = (raw as { toJSNumber: () => number }).toJSNumber();
    return Number.isFinite(value) ? value : 0;
  }
  return 0;
}
