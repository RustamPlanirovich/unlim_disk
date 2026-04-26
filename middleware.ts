import { NextRequest, NextResponse } from 'next/server';
import { verifyAppSessionCookie } from '@/lib/auth/session';

const PROTECTED_PATHS = ['/', '/books', '/backup'];
const AUTH_EXEMPT_PATHS = ['/setup'];
const AUTH_EXEMPT_API_PATHS = ['/api/auth'];
const PUBLIC_API_PREFIXES = ['/api/share/folder/', '/api/share/text/', '/api/stream'];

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

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (isAuthExemptPath(pathname) || isAuthExemptApiPath(pathname)) {
    return NextResponse.next();
  }

  if (pathname.startsWith('/api')) {
    if (isPublicApiPath(pathname)) {
      return NextResponse.next();
    }

    const session = req.cookies.get('ud_session')?.value;
    if (!await verifyAppSessionCookie(session)) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    return NextResponse.next();
  }

  if (!isProtectedPath(pathname)) return NextResponse.next();

  const session = req.cookies.get('ud_session')?.value;
  if (await verifyAppSessionCookie(session)) {
    return NextResponse.next();
  }

  const url = req.nextUrl.clone();
  url.pathname = '/setup';
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|map)$).*)'],
};
