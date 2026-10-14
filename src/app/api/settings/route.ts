import { NextResponse, type NextRequest } from 'next/server';
import { readSettings, writeSettings, AppSettings } from '@/lib/settings/storage';
import { getUserCollectionsPerMonth } from '@/lib/books/collectionQuota';
import { MAX_USER_COLLECTIONS_PER_MONTH } from '@/lib/books/collectionLimits';
import { requireAdmin } from '@/lib/auth/access';

export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  const settings = readSettings();
  return NextResponse.json({
    botToken: settings.botToken ? '***' : '',
    botTokenSet: !!settings.botToken,
    notifyChatId: settings.notifyChatId || '',
    botReceiverEnabled: settings.botReceiverEnabled ?? true,
    userCollectionsPerMonth: getUserCollectionsPerMonth(),
  });
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  const body = await req.json() as Partial<AppSettings & { botToken?: string }>;
  const current = readSettings();

  const updated: AppSettings = { ...current };

  if (body.notifyChatId !== undefined) {
    updated.notifyChatId = body.notifyChatId;
  }

  if (typeof body.botReceiverEnabled === 'boolean') {
    updated.botReceiverEnabled = body.botReceiverEnabled;
  }

  if (body.userCollectionsPerMonth !== undefined) {
    const parsed = Math.floor(Number(body.userCollectionsPerMonth));
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_USER_COLLECTIONS_PER_MONTH) {
      return NextResponse.json(
        { error: `userCollectionsPerMonth must be between 0 and ${MAX_USER_COLLECTIONS_PER_MONTH}` },
        { status: 400 }
      );
    }
    updated.userCollectionsPerMonth = parsed;
  }

  // Only update token if a real value was provided (not the masked placeholder)
  if (body.botToken && body.botToken !== '***') {
    updated.botToken = body.botToken;
  }

  writeSettings(updated);
  return NextResponse.json({ ok: true });
}
