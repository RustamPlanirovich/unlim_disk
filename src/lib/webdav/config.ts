/**
 * Shared WebDAV configuration.
 *
 * Both the WebDAV script (src/scripts/webdav.ts) and the Next.js middleware
 * import from this single file so that ports, base URLs, and the auth secret
 * are always in sync — no copy-paste drift.
 *
 * Environment variables (all optional, sensible defaults for local dev):
 *
 *   PORT             – port the Next.js app listens on  (default: 4010)
 *   WEBDAV_PORT      – port the WebDAV server binds to  (default: 1900)
 *   WEBDAV_API_BASE  – full base URL of the Next.js API (overrides PORT-based default)
 *   WEBDAV_SECRET    – shared secret for WebDAV → API authentication (required at runtime)
 *
 * Trust boundary
 * ──────────────
 * The WebDAV server is a trusted LOCAL process: it runs on the same machine as
 * Next.js, binds to 127.0.0.1, and is launched by the same user.  It is NOT
 * accessible from the network.
 *
 * Authentication works via a symmetric shared secret:
 *   1. The WebDAV script sets "X-WebDAV-Secret: <WEBDAV_SECRET>" on every
 *      outbound request to the Next.js API.
 *   2. The Next.js middleware validates that header and short-circuits the
 *      normal session-cookie check when the secret matches.
 *
 * This avoids forwarding user session cookies across process boundaries while
 * still keeping protected API routes inaccessible from the outside world.
 */

/** Port the Next.js application listens on. */
export const APP_PORT = Number(process.env['PORT'] ?? 4010);

/** Port the WebDAV server binds to. */
export const WEBDAV_PORT = Number(process.env['WEBDAV_PORT'] ?? 1900);

/**
 * Base URL used by the WebDAV script when calling Next.js API routes.
 * Override with WEBDAV_API_BASE for non-standard setups (e.g. a reverse proxy).
 */
export const API_BASE =
  process.env['WEBDAV_API_BASE'] ?? `http://127.0.0.1:${APP_PORT}/api`;

/**
 * Shared secret that authenticates requests from the WebDAV process to the
 * Next.js API.  Must be a non-empty string; the WebDAV server refuses to start
 * without it.
 */
export const WEBDAV_SECRET = process.env['WEBDAV_SECRET'] ?? '';

/** Header name used to carry the shared secret. */
export const WEBDAV_SECRET_HEADER = 'x-webdav-secret';
