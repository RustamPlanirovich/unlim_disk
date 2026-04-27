import { NextResponse } from 'next/server';
import { readSettings, writeSettings, AppSettings } from '@/lib/settings/storage';

export async function GET() {
  const settings = readSettings();
  return NextResponse.json({
    botToken: settings.botToken ? '***' : '',
    botTokenSet: !!settings.botToken,
    notifyChatId: settings.notifyChatId || '',
    botReceiverEnabled: settings.botReceiverEnabled ?? true,
  });
}

export async function POST(req: Request) {
  const body = await req.json() as Partial<AppSettings & { botToken?: string }>;
  const current = readSettings();

  const updated: AppSettings = { ...current };

  if (body.notifyChatId !== undefined) {
    updated.notifyChatId = body.notifyChatId;
  }

  if (typeof body.botReceiverEnabled === 'boolean') {
    updated.botReceiverEnabled = body.botReceiverEnabled;
  }

  // Only update token if a real value was provided (not the masked placeholder)
  if (body.botToken && body.botToken !== '***') {
    updated.botToken = body.botToken;
  }

  writeSettings(updated);
  return NextResponse.json({ ok: true });
}
