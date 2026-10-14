import { NextResponse, type NextRequest } from 'next/server';
import { clearSessionCookie } from '@/lib/auth/session';
import { deleteStoredTelegramSession } from '@/lib/telegram/sessionStorage';
import { resetTelegramClient } from '@/lib/telegram/client';
import { requireAdmin } from '@/lib/auth/access';

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  deleteStoredTelegramSession();
  await resetTelegramClient();
  return clearSessionCookie(NextResponse.json({ ok: true }));
}
