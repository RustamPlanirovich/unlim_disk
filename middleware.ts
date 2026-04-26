import { NextRequest, NextResponse } from 'next/server';
import { verifyAppSessionCookie } from '@/lib/auth/session';

const PROTECTED_PATHS = ['/', '/books', '/backup'];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith('/setup') || pathname === '/api/auth' || pathname.startsWith('/api/auth/')) {
    return NextResponse.next();
  }

  if (pathname.startsWith('/api')) {
    const session = req.cookies.get('ud_session')?.value;
    if (!await verifyAppSessionCookie(session)) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    return NextResponse.next();
  }

  const isProtected = PROTECTED_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`));
  if (!isProtected) return NextResponse.next();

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
