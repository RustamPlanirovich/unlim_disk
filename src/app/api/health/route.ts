import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getBotToken, getNotifyChatId, isBotReceiverEnabled } from '@/lib/settings/storage';

const STATE_FILE = path.join(process.cwd(), 'data', 'bot-receiver-state.json');

function getBotReceiverStatus(): { enabled: boolean; configured: boolean; offset: number | null; stateFileExists: boolean } {
  const configured = !!getBotToken();
  let offset: number | null = null;
  let stateFileExists = false;

  if (fs.existsSync(STATE_FILE)) {
    stateFileExists = true;
    try {
      const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as { offset?: number };
      offset = typeof state.offset === 'number' ? state.offset : null;
    } catch {
      // unreadable state file
    }
  }

  return { enabled: isBotReceiverEnabled(), configured, offset, stateFileExists };
}

function getNotificationStatus(): { configured: boolean; botTokenPresent: boolean; chatIdPresent: boolean } {
  const botToken = getBotToken();
  const chatId = getNotifyChatId();
  return {
    configured: !!botToken && !!chatId,
    botTokenPresent: !!botToken,
    chatIdPresent: !!chatId,
  };
}

export async function GET() {
  const botReceiver = getBotReceiverStatus();
  const notifications = getNotificationStatus();

  const healthy = botReceiver.configured && notifications.configured;

  return NextResponse.json({
    healthy,
    botReceiver,
    notifications,
    checkedAt: new Date().toISOString(),
  });
}
