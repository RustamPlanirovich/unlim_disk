/**
 * Renders page one of a PDF or a DjVu book to an image.
 *
 * An EPUB carries its cover as a file inside the container, so there is
 * something to extract. These two formats carry no such thing: their only
 * possible cover is a picture of the first page.
 *
 * Both go through a command-line decoder — `pdftoppm` from poppler-utils and
 * `ddjvu` from djvulibre — rather than being rasterised in-process. That is not
 * only about DjVu having no JavaScript decoder: pdf.js can draw a page onto a
 * Node canvas, but its OpenJPEG WebAssembly build dies on the JPEG 2000 scans
 * these books are made of, and it dies with SIGSEGV, taking the whole server
 * down with it. A decoder in its own process can only fail its own job.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createLogger } from '@/lib/logger';

const execFileAsync = promisify(execFile);
const logger = createLogger('page-raster');

/** The cover slot in the grid is 320 px tall, so this is sharp at 2x. */
const TARGET_PX = 640;
/** A page that has not decoded in this long is not going to. */
const RENDER_TIMEOUT_MS = 30_000;
/** Beyond this the output is a broken file rather than one page. */
const MAX_RENDER_BYTES = 64 * 1024 * 1024;

export interface RasterPage {
  buffer: Buffer;
  mimeType: string;
}

/**
 * Rasterises the first page with `pdftoppm`. Unlike DjVu this needs the whole
 * file: a PDF's cross-reference table sits at the end, and poppler turns a
 * prefix down with "Couldn't find trailer dictionary".
 */
export async function renderPdfFirstPage(data: Buffer): Promise<RasterPage | null> {
  return renderWithTool({
    data,
    inputName: 'book.pdf',
    outputName: 'page-1.png',
    mimeType: 'image/png',
    command: 'pdftoppm',
    // -singlefile keeps the name asked for instead of appending a page number,
    // and the output is named by prefix, so the extension is left off here.
    args: (input, output) => [
      '-f', '1', '-l', '1', '-singlefile', '-png',
      '-scale-to', String(TARGET_PX),
      input, output.replace(/\.png$/, ''),
    ],
    label: 'PDF',
    packageName: 'poppler-utils',
  });
}

/** Decodes the first page with `ddjvu`. A prefix of the file usually suffices. */
export async function renderDjvuFirstPage(data: Buffer): Promise<RasterPage | null> {
  return renderWithTool({
    data,
    inputName: 'book.djvu',
    outputName: 'page-1.tiff',
    mimeType: 'image/tiff',
    command: 'ddjvu',
    args: (input, output) => ['-format=tiff', '-page=1', `-size=${TARGET_PX}x${TARGET_PX}`, input, output],
    label: 'DjVu',
    packageName: 'djvulibre-bin',
  });
}

interface RasterToolRun {
  data: Buffer;
  inputName: string;
  outputName: string;
  mimeType: string;
  command: string;
  args: (input: string, output: string) => string[];
  label: string;
  /** Named in the log when the decoder itself is missing. */
  packageName: string;
}

/**
 * Runs one decoder over a temporary copy of the book. Both tools take a path
 * rather than a stream, and both seek around the document, so the bytes have to
 * land on disk first.
 */
async function renderWithTool(run: RasterToolRun): Promise<RasterPage | null> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'book-cover-'));
  const input = path.join(directory, run.inputName);
  const output = path.join(directory, run.outputName);
  try {
    await fs.writeFile(input, run.data);
    await execFileAsync(run.command, run.args(input, output), {
      timeout: RENDER_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const stats = await fs.stat(output);
    if (stats.size === 0 || stats.size > MAX_RENDER_BYTES) return null;
    return { buffer: await fs.readFile(output), mimeType: run.mimeType };
  } catch (error) {
    // ENOENT here is the decoder missing, not the book: worth saying plainly,
    // because every cover of that format then fails for the same one reason.
    if (isMissingExecutable(error)) {
      logger.warn(`${run.command} not found; ${run.label} covers need the ${run.packageName} package`);
    } else {
      logger.warn(`${run.label} page render failed`, { message: describe(error), bytes: run.data.length });
    }
    return null;
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

function isMissingExecutable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
