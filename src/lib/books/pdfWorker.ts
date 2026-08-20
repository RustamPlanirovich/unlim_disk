import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

/**
 * Points pdf.js at its worker file.
 *
 * The bundler inlines pdf.js into a server chunk, and pdf.js then looks for
 * `pdf.worker.mjs` next to that chunk — where nothing ever puts it. Loading it
 * fails with "Setting up fake worker failed", every PDF read returns nothing,
 * and the failure is silent because callers treat an unreadable PDF as a book
 * without metadata. The file itself is right there in node_modules; it only
 * has to be named.
 */

const WORKER_RELATIVE_PATH = path.join('node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.mjs');

let resolved: string | null | undefined;

function findWorker(): string | null {
  const candidates = [
    process.env['PDFJS_WORKER_SRC'],
    path.join(process.cwd(), WORKER_RELATIVE_PATH),
    path.join(process.cwd(), '.next', 'standalone', WORKER_RELATIVE_PATH),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Call before `getDocument`; safe to call repeatedly, the lookup is cached. */
export function configurePdfWorker(pdfjs: { GlobalWorkerOptions: { workerSrc: string } }): void {
  if (resolved === undefined) resolved = findWorker();
  if (!resolved) return;
  // Overwrites whatever the bundle left here on purpose: that value is the
  // chunk-relative path that does not resolve, and leaving it in place is how
  // this went unnoticed.
  const href = pathToFileURL(resolved).href;
  if (pdfjs.GlobalWorkerOptions.workerSrc !== href) pdfjs.GlobalWorkerOptions.workerSrc = href;
}
