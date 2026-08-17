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
const POLL_INTERVAL_MS = 3000;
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

class BotReceiver {
  private isRunning = false;
  private isShuttingDown = false;
  private offset = 0;
  private readonly lease = new WorkerLease('bot-receiver');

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
      this.offset = Math.max(this.offset, update.update_id);
      this.saveState();
      await this.handleUpdate(update);
    }
  }

  private async handleUpdate(update: TelegramBotUpdate): Promise<void> {
    const message = update.message;
    if (!message) return;
    if (message.from?.is_bot) return;
    if (message.chat?.type !== 'private') return;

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
      addItem(groupId, {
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
