/**
 * How to serve bytes that a user uploaded, from the app's own origin.
 *
 * Whatever is rendered from this origin runs with every visitor's session, so an
 * uploaded HTML page or SVG opened from a shared link could call the admin API as
 * the admin who clicked it. Rendering inline is therefore reserved for types that
 * cannot carry script; everything else is handed over as a download, and is
 * sandboxed in case a browser renders it anyway.
 */

/** Types a browser may render inline without running anything they contain. */
const SAFE_INLINE_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
]);

export function isSafeInlineType(mimeType: string): boolean {
  const type = (mimeType.split(';')[0] ?? '').trim().toLowerCase();
  return SAFE_INLINE_TYPES.has(type) || type.startsWith('video/') || type.startsWith('audio/');
}

/**
 * Headers for a response that carries user content of the given type.
 *
 * `private`: these responses are access-checked or reached through a share
 * token, so a proxy or CDN must not keep a copy for the next visitor.
 *
 * `sandbox` goes only on the types that are not safe inline. It bites only when
 * the response is opened as a document — an <img> or a fetch ignores it — but
 * Chrome will not run its PDF viewer in a sandboxed document, so it cannot be
 * applied across the board.
 */
export function untrustedContentHeaders(mimeType: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  };
  if (!isSafeInlineType(mimeType)) {
    headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
  }
  return headers;
}
