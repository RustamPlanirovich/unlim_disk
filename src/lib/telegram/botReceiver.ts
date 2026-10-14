import fs from 'fs';
import path from 'path';
import { getTelegramClient } from './client';
import { addCachedMessages } from './messageCache';
import { addItem } from '@/lib/diskIndex/operations';
import { getActiveGroupId } from '@/lib/groups/storage';
import { logUploadEvent } from '@/lib/upload/uploadLog';
import { getBotToken, isBotReceiverEnabled } from '@/lib/settings/storage';
import { WorkerLease } from '@/lib/state/lease';
import { dataPath } from '@/lib/paths';
import { getStateDb } from '@/lib/state/db';
const POLL_INTERVAL_MS = 3000;
/** Tries one update gets before it is given up on and acknowledged. */
const MAX_UPDATE_ATTEMPTS = 3;
const STATE_FILE = dataPath('bot-receiver-state.json');

interface TelegramBotUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: { id: number; is_bot?: boolean; username?: string; first_name?: string; last_name?: string };
    chat?: { id: number; type: string; username?: string; first_name?: string; last_name?: string };
    document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
    photo?: Array<{ file_id: string; file_size?: number; width: number; height: number }>;
    caption?: string;
  };
}

let receiverInstance: BotReceiver | null = null;

/**
 * Telegram user ids allowed to send files to the bot: every account the server
 * itself is signed in with (the session pool keys its rows by user id), plus the
 * comma-separated ids in TELEGRAM_BOT_ALLOWED_USER_IDS.
 */
function allowedSenderIds(): Set<string> {
  const ids = new Set(
    (process.env['TELEGRAM_BOT_ALLOWED_USER_IDS'] ?? '')
      .split(',')
      .map(id => id.trim())
      .filter(id => /^\d+$/.test(id)),
  );
  try {
    const rows = getStateDb().prepare('SELECT id FROM telegram_sessions').all() as { id: string }[];
    for (const row of rows) ids.add(String(row.id));
  } catch (err) {
    logUploadEvent('warn', 'Bot receiver could not read the server accounts', { message: err instanceof Error ? err.message : String(err) });
  }
  return ids;
}

class BotReceiver {
  private isRunning = false;
  private isShuttingDown = false;
  private offset = 0;
  private readonly lease = new WorkerLease('bot-receiver');
  private readonly reportedSenders = new Set<string>();
  private readonly failedAttempts = new Map<number, number>();

  private loadState(): void {
    try {
      if (!fs.existsSync(STATE_FILE)) return;
      const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as { offset?: number };
      if (typeof state.offset === 'number') this.offset = state.offset;
    } catch (err) {
      logUploadEvent('warn', 'Bot receiver state load failed', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  private saveState(): void {
    try {
      const dir = path.dirname(STATE_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ offset: this.offset }, null, 2), 'utf-8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (err) {
      logUploadEvent('warn', 'Bot receiver state save failed', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  async start(): Promise<void> {
    if (!isBotReceiverEnabled()) return;
    if (this.isRunning) return;
    if (!this.lease.acquire()) {
      logUploadEvent('info', 'Bot receiver: another process holds the lease — skipping start');
      return;
    }
    const BOT_TOKEN = getBotToken();
    if (!BOT_TOKEN) {
      logUploadEvent('warn', 'Bot receiver skipped because TELEGRAM_BOT_TOKEN is missing');
      return;
    }

    this.loadState();
    this.isRunning = true;
    this.isShuttingDown = false;
    logUploadEvent('info', 'Bot receiver started');

    while (this.isRunning && !this.isShuttingDown) {
      try {
        await this.pollOnce();
      } catch (err) {
        logUploadEvent('error', 'Bot receiver loop error', { message: err instanceof Error ? err.message : String(err) });
      }

      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  stop(): void {
    this.isShuttingDown = true;
    this.isRunning = false;
    this.lease.release();
  }

  private async pollOnce(): Promise<void> {
    const token = getBotToken();
    const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates?timeout=0&offset=${this.offset + 1}`);
    if (!res.ok) throw new Error(`getUpdates failed: ${res.status}`);

    const data = await res.json() as { ok: boolean; result: TelegramBotUpdate[] };
    if (!data.ok) throw new Error('Telegram getUpdates returned not ok');

    for (const update of data.result || []) {
      // Acknowledged only once handled. The offset used to be saved first, so a
      // file that failed — a network error, a send that timed out — was gone for
      // good: Telegram does not hand an acknowledged update out again.
      try {
        await this.handleUpdate(update);
        this.failedAttempts.delete(update.update_id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const attempts = (this.failedAttempts.get(update.update_id) ?? 0) + 1;
        if (attempts < MAX_UPDATE_ATTEMPTS) {
          this.failedAttempts.set(update.update_id, attempts);
          logUploadEvent('warn', 'Bot receiver will retry an update', { updateId: update.update_id, attempts, message });
          // Stop here: the next poll starts again from this update.
          return;
        }
        this.failedAttempts.delete(update.update_id);
        logUploadEvent('error', 'Bot receiver gave up on an update', { updateId: update.update_id, attempts, message });
        await this.tellSender(update, `Не удалось сохранить файл: ${message}`);
      }
      this.offset = Math.max(this.offset, update.update_id);
      this.saveState();
    }
  }

  /** Best effort: the sender should hear that their file did not make it. */
  private async tellSender(update: TelegramBotUpdate, text: string): Promise<void> {
    const chatId = update.message?.chat?.id;
    if (chatId === undefined) return;
    try {
      await fetch(`https://api.telegram.org/bot${getBotToken()}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, reply_to_message_id: update.message?.message_id }),
      });
    } catch {
      // Nothing else to do; the failure is already in the upload log.
    }
  }

  /**
   * Whether this sender may write into the disk.
   *
   * A bot can be found and messaged by anyone on Telegram, and every file it
   * received used to be posted into the active group as shared content. Now only
   * the server's own account and the ids in TELEGRAM_BOT_ALLOWED_USER_IDS are.
   */
  private isAllowedSender(fromId: number | undefined): boolean {
    return fromId !== undefined && allowedSenderIds().has(String(fromId));
  }

  private async handleUpdate(update: TelegramBotUpdate): Promise<void> {
    const message = update.message;
    if (!message) return;
    if (message.from?.is_bot) return;
    if (message.chat?.type !== 'private') return;

    if (!this.isAllowedSender(message.from?.id)) {
      const sender = String(message.from?.id ?? 'unknown');
      // Once per sender, with the id, so the admin can add it if it is someone
      // they meant to let in.
      if (!this.reportedSenders.has(sender)) {
        this.reportedSenders.add(sender);
        logUploadEvent('warn', 'Bot receiver ignored a file from a sender not on the allow list', {
          senderId: sender,
          username: message.from?.username,
          hint: 'Add the id to TELEGRAM_BOT_ALLOWED_USER_IDS to accept files from this account',
        });
      }
      return;
    }

    const file = message.document || message.photo?.[message.photo.length - 1];
    if (!file) return;

    const token = getBotToken();
    const fileId = file.file_id;
    const isPhoto = !message.document && !!message.photo;
    const mimeType = message.document?.mime_type || (isPhoto ? 'image/jpeg' : 'application/octet-stream');
    const metaName = message.document?.file_name?.trim() || (isPhoto ? `photo_${message.message_id}.jpg` : `file_${message.message_id}`);
    const groupId = getActiveGroupId();

    const fileInfoRes = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    if (!fileInfoRes.ok) throw new Error(`getFile failed: ${fileInfoRes.status}`);

    const fileInfo = await fileInfoRes.json() as { ok: boolean; result: { file_path: string } };
    if (!fileInfo.ok || !fileInfo.result?.file_path) throw new Error('Telegram getFile returned no file_path');

    const downloadRes = await fetch(`https://api.telegram.org/file/bot${token}/${fileInfo.result.file_path}`);
    if (!downloadRes.ok) throw new Error(`download failed: ${downloadRes.status}`);

    const buffer = Buffer.from(await downloadRes.arrayBuffer());
    const client = await getTelegramClient();
    const sent = await client.sendFile(groupId, {
      file: buffer,
      caption: JSON.stringify({
        filename: metaName,
        path: '/',
        mimeType,
        source: 'bot-receiver',
      }),
      forceDocument: true,
    });

    if (sent) {
      addCachedMessages([sent as any]);
      const doc = (sent as any).media?.document;
      await addItem(groupId, {
        id: (sent as any).id,
        type: 'file',
        filename: metaName,
        path: '/',
        size: parseInt(doc?.size || `${buffer.length}`) || buffer.length,
        mimeType: doc?.mimeType || mimeType,
        date: (sent as any).date,
      });
      logUploadEvent('info', 'Bot receiver ingested file', { filename: metaName, messageId: message.message_id });
    }
  }
}

export function getBotReceiver(): BotReceiver {
  if (!receiverInstance) receiverInstance = new BotReceiver();
  return receiverInstance;
}
