import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const NOTIFY_CHAT_ID = process.env.TELEGRAM_BOT_NOTIFY_CHAT_ID;
const BOT_RECEIVER_ENABLED = process.env.TELEGRAM_BOT_RECEIVER !== 'false';
const STATE_FILE = path.join(process.cwd(), 'data', 'bot-receiver-state.json');

function getBotReceiverStatus(): { enabled: boolean; configured: boolean; offset: number | null; stateFileExists: boolean } {
  const configured = !!BOT_TOKEN;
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

  return { enabled: BOT_RECEIVER_ENABLED, configured, offset, stateFileExists };
}

function getNotificationStatus(): { configured: boolean; botTokenPresent: boolean; chatIdPresent: boolean } {
  return {
    configured: !!BOT_TOKEN && !!NOTIFY_CHAT_ID,
    botTokenPresent: !!BOT_TOKEN,
    chatIdPresent: !!NOTIFY_CHAT_ID,
  };
}

export async function GET() {
  const botReceiver = getBotReceiverStatus();
  const notifications = getNotificationStatus();

  const healthy = botReceiver.configured && notifications.configured;

  return NextResponse.json(
    {
      healthy,
      botReceiver,
      notifications,
      checkedAt: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 }
  );
}
