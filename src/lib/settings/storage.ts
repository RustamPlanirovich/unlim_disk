import { getStateDb } from '../state/db';

export interface AppSettings {
  botToken?: string;
  notifyChatId?: string;
  botReceiverEnabled?: boolean;
  /** How many book collections one plain user may generate per calendar month. */
  userCollectionsPerMonth?: number;
}

const SETTINGS_KEYS: Array<keyof AppSettings> = ['botToken', 'notifyChatId', 'botReceiverEnabled', 'userCollectionsPerMonth'];

export function readSettings(): AppSettings {
  const database = getStateDb();
  const rows = database.prepare('SELECT key, value_json FROM app_settings').all() as Array<{ key: keyof AppSettings; value_json: string }>;
  const settings: AppSettings = {};

  for (const row of rows) {
    settings[row.key] = JSON.parse(row.value_json) as never;
  }

  return settings;
}

export function writeSettings(settings: AppSettings): void {
  const database = getStateDb();
  const deleteStatement = database.prepare('DELETE FROM app_settings WHERE key = ?');
  const upsertStatement = database.prepare(`
    INSERT OR REPLACE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `);

  const transaction = database.transaction((nextSettings: AppSettings) => {
    const now = Date.now();
    for (const key of SETTINGS_KEYS) {
      const value = nextSettings[key];
      if (value === undefined) {
        deleteStatement.run(key);
      } else {
        upsertStatement.run(key, JSON.stringify(value), now);
      }
    }
  });

  transaction(settings);
}

export function getBotToken(): string | undefined {
  return readSettings().botToken || process.env['TELEGRAM_BOT_TOKEN'];
}

export function getNotifyChatId(): string | undefined {
  return readSettings().notifyChatId || process.env['TELEGRAM_BOT_NOTIFY_CHAT_ID'];
}

export function isBotReceiverEnabled(): boolean {
  const s = readSettings();
  if (typeof s.botReceiverEnabled === 'boolean') return s.botReceiverEnabled;
  return process.env['TELEGRAM_BOT_RECEIVER'] !== 'false';
}
