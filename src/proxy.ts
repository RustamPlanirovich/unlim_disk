import { NextRequest, NextResponse } from 'next/server';
import { hasLocalConfiguredTelegramSession, getSessionData } from '@/lib/auth/session';
import { hasWebDAVSecret } from '@/lib/webdav/config';

const PROTECTED_PATHS = ['/', '/books', '/backup', '/settings', '/trash', '/favorites', '/my'];
const AUTH_EXEMPT_PATHS = ['/setup'];
const AUTH_EXEMPT_API_PATHS = ['/api/auth'];
// /api/health is public so uptime monitoring can reach it; it returns only a
// status summary to anonymous callers and full diagnostics to admins.
const PUBLIC_API_PREFIXES = ['/api/share/folder/', '/api/share/file/', '/api/share/text/', '/api/stream', '/api/health'];

// `/books` is deliberately absent: the library is grantable to plain users via
// `allowed_sections`. Middleware runs on the Edge runtime and cannot open the
// SQLite state db, so it cannot resolve those sections itself — the per-section
// gate lives in the API routes backing each tab, plus the client-side nav.
// `/books/analytics` stays admin-only and still matches by prefix.
const ADMIN_ONLY_PATHS = ['/books/analytics', '/backup', '/settings', '/trash'];
const ADMIN_ONLY_API_PREFIXES = [
  '/api/admin',
  '/api/backup',
  // The AI-analytics screen: search index, worker, prompts, evaluation and the
  // LLM-backed generators. `/api/books/collections` deliberately stays out —
  // that is the read-only view of the finished collections a plain user gets.
  '/api/books/ai-metadata',
  '/api/books/prompt-settings',
  '/api/books/recommendations',
  '/api/books/recommendation-ratings',
  '/api/books/search-index',
  '/api/groups',
  '/api/settings',
  '/api/trash',
  '/api/delete',
  '/api/rename',
  '/api/move',
  '/api/create-folder',
  '/api/create-text',
  '/api/update-text',
  '/api/metadata',
  '/api/upload',
  // Matching is by path segment, so `/api/upload` above does not reach these
  // two siblings: they pause the global upload worker and expose every user's
  // filenames in the upload log.
  '/api/upload-status',
  '/api/upload-log',
  '/api/bulk-upload',
  '/api/telegram-sessions',
  // Unlinks the server's own Telegram session — the disk itself. Signing out of
  // the web app is `POST /api/auth {action:'logout'}`, open to everyone.
  '/api/logout',
  // The analytics screen's search: it can trigger a full index sync and paid
  // embedding calls. Readers search the library through /api/books/library.
  '/api/books/search',
];

// `/api/my` is deliberately absent from the list above and must stay absent.
// Those are the shared-space write endpoints: they take ids and paths straight
// from the request body and rely on this gate having established that the caller
// is an admin. The personal endpoints do their own authorisation instead, in
// lib/userspace/guard, because their caller is by definition not an admin — they
// resolve the owner, the group and the allowed path themselves and never read
// any of the three from the request.


function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`));
}

function isAuthExemptPath(pathname: string): boolean {
  return AUTH_EXEMPT_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`));
}

function isAuthExemptApiPath(pathname: string): boolean {
  return AUTH_EXEMPT_API_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`));
}

function isPublicApiPath(pathname: string): boolean {
  return PUBLIC_API_PREFIXES.some(path => pathname === path || pathname.startsWith(path));
}

function isAdminOnlyPath(pathname: string): boolean {
  return ADMIN_ONLY_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`));
}

function isAdminOnlyApiPath(pathname: string): boolean {
  return ADMIN_ONLY_API_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Returns true when the request carries a valid WebDAV shared secret.
 */
function isWebDAVRequest(req: NextRequest): boolean {
  return hasWebDAVSecret(req.headers);
}

/**
 * Next 16 calls this file `proxy.ts` and the function `proxy`; `middleware.ts`
 * still loads, deprecated. Same gate as before.
 */
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const hasServerSession = hasLocalConfiguredTelegramSession(req.url);

  if (isAuthExemptPath(pathname) || isAuthExemptApiPath(pathname)) {
    return NextResponse.next();
  }

  const session = req.cookies.get('ud_session')?.value;
  const sessionData = await getSessionData(session);
  const isAuthenticated = hasServerSession || sessionData !== null;
  const isAdmin = hasServerSession || sessionData?.role === 'admin';

  if (pathname.startsWith('/api')) {
    if (isPublicApiPath(pathname)) {
      return NextResponse.next();
    }

    // Allow requests from the local WebDAV process authenticated via shared secret.
    if (isWebDAVRequest(req)) {
      return NextResponse.next();
    }

    if (!isAuthenticated) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    if (isAdminOnlyApiPath(pathname) && !isAdmin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    return NextResponse.next();
  }

  if (!isProtectedPath(pathname)) return NextResponse.next();

  if (!isAuthenticated) {
    const url = req.nextUrl.clone();
    url.pathname = '/setup';
    return NextResponse.redirect(url);
  }

  if (isAdminOnlyPath(pathname) && !isAdmin) {
    const url = req.nextUrl.clone();
    url.pathname = '/';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|map)$).*)'],
};
