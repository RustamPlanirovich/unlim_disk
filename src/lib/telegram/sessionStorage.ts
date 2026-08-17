import fs from 'fs';
import path from 'path';
import { dataPath } from '@/lib/paths';

const SESSION_FILE = dataPath('telegram-session.json');

interface StoredTelegramSession {
  session: string;
  updatedAt: string;
}

function ensureDataDir(): void {
  fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
}

export function getStoredTelegramSession(): string | undefined {
  try {
    if (!fs.existsSync(SESSION_FILE)) return undefined;
    const data = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf-8')) as Partial<StoredTelegramSession>;
    return typeof data.session === 'string' && data.session ? data.session : undefined;
  } catch {
    return undefined;
  }
}

export function saveStoredTelegramSession(session: string): void {
  ensureDataDir();
  const data: StoredTelegramSession = {
    session,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(SESSION_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

export function getTelegramSessionString(): string | undefined {
  return getStoredTelegramSession() || process.env['TELEGRAM_SESSION'];
}

export function deleteStoredTelegramSession(): void {
  try {
    if (fs.existsSync(SESSION_FILE)) {
      fs.unlinkSync(SESSION_FILE);
    }
  } catch {
    // ignore
  }
}
