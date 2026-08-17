import { NextResponse } from 'next/server';
import { clearSessionCookie } from '@/lib/auth/session';
import { deleteStoredTelegramSession } from '@/lib/telegram/sessionStorage';
import { resetTelegramClient } from '@/lib/telegram/client';

export async function POST() {
  deleteStoredTelegramSession();
  await resetTelegramClient();
  return clearSessionCookie(NextResponse.json({ ok: true }));
}
