import JSZip from 'jszip';
import { configurePdfWorker } from './pdfWorker';
import { inflateSync } from 'zlib';
import { getTelegramClient } from '@/lib/telegram/client';
import { openRemoteBook, readCentralDirectory, readEntry } from './zipRange';

const MAX_SAMPLE_BYTES = 3 * 1024 * 1024;
export const MAX_STRUCTURED_SAMPLE_BYTES = 16 * 1024 * 1024;
/** How many documents to pull out of an EPUB, matching the previous behaviour. */
const EPUB_PARTS = 4;

export function getBookExtension(filename: string): string {
  return filename.split('.').pop()?.toLowerCase() || '';
}

export async function downloadBookSample(groupId: string, messageId: number, maxBytes = MAX_SAMPLE_BYTES): Promise<Buffer> {
  const client = await getTelegramClient();
  const messages = await client.getMessages(groupId, { ids: [messageId] });
  const message = messages[0];
  if (!message?.media) return Buffer.alloc(0);

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of client.iterDownload({ file: message.media, requestSize: 256 * 1024 })) {
    const buffer = Buffer.from(chunk);
    chunks.push(buffer);
    total += buffer.length;
    if (total >= maxBytes) break;
  }
  return Buffer.concat(chunks, Math.min(total, maxBytes));
}

/**
 * Extracts sample text for a book, choosing the cheapest access pattern per
 * format. EPUB is read by range because it is a ZIP: its index sits at the end
 * of the file, so a truncated prefix is unreadable no matter how large.
 */
export async function extractBookText(groupId: string, messageIds: number[], extension: string): Promise<string> {
  const first = messageIds[0];
  if (first === undefined) return '';

  if (extension === 'epub') {
    return extractEpubTextByRange(groupId, messageIds);
  }
  const maxBytes = extension === 'pdf' || extension === 'djvu' || extension === 'djv'
    ? MAX_STRUCTURED_SAMPLE_BYTES
    : undefined;
  const sample = await downloadBookSample(groupId, first, maxBytes);
  return extractBookSampleText(sample, extension);
}

async function extractEpubTextByRange(groupId: string, messageIds: number[]): Promise<string> {
  const file = await openRemoteBook(groupId, messageIds);
  if (!file) return '';

  const entries = await readCentralDirectory(file);
  const documents = entries
    .filter(entry => !entry.encrypted && entry.compressedSize > 0 && /\.(xhtml|html|htm)$/i.test(entry.name))
    .slice(0, EPUB_PARTS);
  if (documents.length === 0) return '';

  const parts: string[] = [];
  for (const entry of documents) {
    try {
      const raw = await readEntry(file, entry);
      parts.push(stripTags(raw.toString('utf-8')));
    } catch {
      // One unreadable chapter must not discard the rest of the book.
    }
  }
  return compactText(parts.join('\n'), 16_000);
}

export async function extractBookSampleText(buffer: Buffer, extension: string): Promise<string> {
  if (buffer.length === 0) return '';

  if (extension === 'epub') {
    const zip = await JSZip.loadAsync(buffer);
    const htmlFiles = Object.values(zip.files)
      .filter(file => !file.dir && /\.(xhtml|html|htm)$/i.test(file.name))
      .slice(0, 4);
    const parts = await Promise.all(htmlFiles.map(file => file.async('string').then(stripTags).catch(() => '')));
    return compactText(parts.join('\n'), 16_000);
  }

  if (extension === 'txt') {
    return compactText(decodeTextBuffer(buffer), 16_000);
  }

  if (extension === 'fb2') {
    return compactText(extractFb2Text(decodeTextBuffer(buffer)), 16_000);
  }

  if (extension === 'pdf') {
    const pdfText = await extractPdfText(buffer).catch(() => '');
    if (pdfText) return compactText(pdfText, 16_000);
  }

  if (extension === 'djvu' || extension === 'djv') {
    const djvuText = extractDjvuTextLayer(buffer);
    if (djvuText) return compactText(djvuText, 16_000);
  }

  return compactText(
    buffer
      .toString('latin1')
      .replace(/[^\x20-\x7EА-Яа-яЁё\n\r\t]+/g, ' '),
    8_000,
  );
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  configurePdfWorker(pdfjs);
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
  });
  const document = await loadingTask.promise;
  const maxPages = Math.min(document.numPages, 8);
  const parts: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((item: unknown) => {
          if (!item || typeof item !== 'object' || !('str' in item)) return '';
          const value = (item as { str?: unknown }).str;
          return typeof value === 'string' ? value : '';
        })
        .filter(Boolean)
        .join(' ');
      if (pageText) parts.push(pageText);
    }
  } finally {
    await document.destroy();
  }
  return parts.join('\n');
}

function stripTags(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeTextBuffer(buffer: Buffer): string {
  const head = buffer.subarray(0, 512).toString('ascii');
  const encoding = head.match(/encoding=["']([^"']+)["']/i)?.[1]?.toLowerCase();
  if (encoding && encoding !== 'utf-8' && encoding !== 'utf8') {
    try {
      return new TextDecoder(encoding).decode(buffer);
    } catch {}
  }
  return buffer.toString('utf-8');
}

function extractFb2Text(value: string): string {
  const titleInfo = value.match(/<title-info[\s\S]*?<\/title-info>/i)?.[0] || '';
  const bookTitle = stripTags(titleInfo.match(/<book-title[\s\S]*?<\/book-title>/i)?.[0] || '');
  const authors = Array.from(titleInfo.matchAll(/<author[\s\S]*?<\/author>/gi))
    .map(match => stripTags(match[0]))
    .filter(Boolean)
    .slice(0, 4)
    .join(', ');
  const body = value.match(/<body[\s\S]*?<\/body>/i)?.[0] || value;
  const paragraphs = Array.from(body.matchAll(/<(?:p|v|subtitle|text-author)[^>]*>([\s\S]*?)<\/(?:p|v|subtitle|text-author)>/gi))
    .map(match => stripTags(match[1] || ''))
    .filter(Boolean)
    .slice(0, 220);
  return [bookTitle, authors, ...paragraphs].filter(Boolean).join('\n');
}

function extractDjvuTextLayer(buffer: Buffer): string {
  const chunks: Buffer[] = [];
  collectDjvuTextChunks(buffer, 0, buffer.length, chunks);
  const parts = chunks
    .map(chunk => decodeTextBuffer(chunk))
    .map(text => text.replace(/[^\p{L}\p{N}\p{P}\p{Zs}\n\r\t]+/gu, ' '))
    .filter(text => text.trim().length > 0);
  return parts.join('\n');
}

function collectDjvuTextChunks(buffer: Buffer, start: number, end: number, chunks: Buffer[]): void {
  let offset = start;
  while (offset + 8 <= end) {
    const id = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32BE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + size, end);
    if (dataEnd < dataStart) break;

    if ((id === 'FORM' || id === 'LIST' || id === 'CAT ') && dataStart + 4 <= dataEnd) {
      collectDjvuTextChunks(buffer, dataStart + 4, dataEnd, chunks);
    } else if (id === 'TXTa') {
      chunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (id === 'TXTz') {
      try {
        chunks.push(inflateSync(buffer.subarray(dataStart, dataEnd)));
      } catch {
        // Corrupt or partial compressed text layer; fall back to printable scan.
      }
    }

    offset = dataEnd + (size % 2);
  }
}

function compactText(value: string, maxLength: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}
