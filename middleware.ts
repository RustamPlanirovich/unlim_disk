import { NextRequest, NextResponse } from 'next/server';
import { hasLocalConfiguredTelegramSession, verifyAppSessionCookie } from '@/lib/auth/session';
import { WEBDAV_SECRET, WEBDAV_SECRET_HEADER } from '@/lib/webdav/config';

const PROTECTED_PATHS = ['/', '/books', '/backup'];
const AUTH_EXEMPT_PATHS = ['/setup'];
const AUTH_EXEMPT_API_PATHS = ['/api/auth'];
const PUBLIC_API_PREFIXES = ['/api/share/folder/', '/api/share/file/', '/api/share/text/', '/api/stream'];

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

/**
 * Returns true when the request carries a valid WebDAV shared secret.
 *
 * The WebDAV server is a trusted local process (127.0.0.1, same user).
 * It authenticates via a symmetric secret in the X-WebDAV-Secret header
 * instead of forwarding user session cookies across process boundaries.
 *
 * The check is intentionally skipped when WEBDAV_SECRET is not configured
 * so that a missing env var never accidentally opens a backdoor.
 */
function isWebDAVRequest(req: NextRequest): boolean {
  if (!WEBDAV_SECRET) return false;
  return req.headers.get(WEBDAV_SECRET_HEADER) === WEBDAV_SECRET;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const hasServerSession = hasLocalConfiguredTelegramSession(req.url);

  if (isAuthExemptPath(pathname) || isAuthExemptApiPath(pathname)) {
    return NextResponse.next();
  }

  if (pathname.startsWith('/api')) {
    if (isPublicApiPath(pathname)) {
      return NextResponse.next();
    }

    // Allow requests from the local WebDAV process authenticated via shared secret.
    if (isWebDAVRequest(req)) {
      return NextResponse.next();
    }

    const session = req.cookies.get('ud_session')?.value;
    if (!hasServerSession && !(await verifyAppSessionCookie(session))) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    return NextResponse.next();
  }

  if (!isProtectedPath(pathname)) return NextResponse.next();

  const session = req.cookies.get('ud_session')?.value;
  if (hasServerSession || (await verifyAppSessionCookie(session))) {
    return NextResponse.next();
  }

  const url = req.nextUrl.clone();
  url.pathname = '/setup';
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|map)$).*)'],
};
