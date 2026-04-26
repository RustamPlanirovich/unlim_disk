import { getTelegramClient } from './client';
import { getActiveGroupId } from '@/lib/groups/storage';
import { logUploadEvent } from '@/lib/upload/uploadLog';
import { getBotToken, getNotifyChatId } from '@/lib/settings/storage';

export async function sendBotNotification(message: string): Promise<void> {
  const BOT_TOKEN = getBotToken();
  const NOTIFICATION_CHAT_ID = getNotifyChatId();
  if (!BOT_TOKEN || !NOTIFICATION_CHAT_ID) return;

  try {
    const client = await getTelegramClient();
    await client.sendMessage(NOTIFICATION_CHAT_ID, {
      message,
    });
    logUploadEvent('info', 'Bot notification sent', { chatId: NOTIFICATION_CHAT_ID });
  } catch (err) {
    logUploadEvent('warn', 'Bot notification failed', { message: err instanceof Error ? err.message : String(err) });
  }
}

export async function notifyUploadCreated(filename: string, path: string, source: string): Promise<void> {
  const groupId = getActiveGroupId();
  await sendBotNotification(`Новый файл: ${filename}\nПапка: ${path}\nИсточник: ${source}\nГруппа: ${groupId}`);
}
