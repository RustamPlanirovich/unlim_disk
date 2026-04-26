import fs from 'fs';
import path from 'path';

const SETTINGS_FILE = path.join(process.cwd(), 'data', 'settings.json');

export interface AppSettings {
  botToken?: string;
  notifyChatId?: string;
  botReceiverEnabled?: boolean;
}

export function readSettings(): AppSettings {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')) as AppSettings;
    }
  } catch {}
  return {};
}

export function writeSettings(settings: AppSettings): void {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf-8');
}

export function getBotToken(): string | undefined {
  return readSettings().botToken || process.env.TELEGRAM_BOT_TOKEN;
}

export function getNotifyChatId(): string | undefined {
  return readSettings().notifyChatId || process.env.TELEGRAM_BOT_NOTIFY_CHAT_ID;
}

export function isBotReceiverEnabled(): boolean {
  const s = readSettings();
  if (typeof s.botReceiverEnabled === 'boolean') return s.botReceiverEnabled;
  return process.env.TELEGRAM_BOT_RECEIVER !== 'false';
}
