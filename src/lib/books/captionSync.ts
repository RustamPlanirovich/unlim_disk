import { editCaptionWithAnyAccount, stringifyMetadataCaption } from '@/lib/drive/messageMetadata';
import { getTelegramClient } from '@/lib/telegram/client';
import { updateCachedMessages } from '@/lib/telegram/messageCache';
import { createLogger } from '@/lib/logger';
import { PERMANENT_PREFIX } from './permanentError';

const logger = createLogger('caption-sync');

export interface CaptionMetadata {
  author?: string;
  year?: string;
  description?: string;
  /**
   * Отображаемое имя файла. Единственное поле, которое пишется поверх: имя в
   * подписи есть всегда, а поменять его могли только здесь — вручную через
   * `/api/metadata` или по названию, вытащенному из самого файла.
   */
  filename?: string;
}

/**
 * Copies metadata into the message caption that holds it in Telegram.
 *
 * Each uploaded file carries a JSON caption, and a rebuild reconstructs the
 * whole index from those captions — so anything not written back here survives
 * only as long as the local database does. Manual edits already go through
 * `/api/metadata`; this is the same write for the fields the indexer worked
 * out on its own.
 *
 * Fills gaps only. The caption is what a rebuild trusts, and a background job
 * has no business overruling a value a person put there.
 *
 * Telegram only lets an account edit its own messages, and a library that grew
 * through forwards and transfers holds plenty of messages this account did not
 * post. Those are recognised from the message itself and skipped, so an
 * impossible write is never attempted.
 */
export interface CaptionSyncResult {
  /** Messages whose caption was rewritten. */
  edited: number;
  /** Messages posted by another account, which this one may not edit. */
  foreign: number;
}

export async function syncBookCaption(groupId: string, messageIds: number[], fields: CaptionMetadata): Promise<CaptionSyncResult> {
  const { filename, ...gapFields } = fields;
  const wanted = Object.entries(gapFields).filter(([, value]) => typeof value === 'string' && value.trim() !== '');
  const wantedFilename = typeof filename === 'string' ? filename.trim() : '';
  if ((wanted.length === 0 && !wantedFilename) || messageIds.length === 0) return { edited: 0, foreign: 0 };

  const client = await getTelegramClient();
  const messages = await client.getMessages(groupId, { ids: messageIds });
  const edited: unknown[] = [];
  let foreign = 0;

  for (const message of messages) {
    if (!message?.message) continue;
    // `out` is set on messages this account sent. Editing anyone else's is
    // refused with MESSAGE_AUTHOR_REQUIRED, so there is nothing to try.
    if (message.out !== true) {
      foreign += 1;
      continue;
    }

    let caption: Record<string, unknown>;
    try {
      caption = JSON.parse(message.message) as Record<string, unknown>;
    } catch {
      // Not one of our captions — an unrelated message in the group.
      continue;
    }
    if (typeof caption !== 'object') continue;

    let changed = false;
    if (wantedFilename) {
      // У составной загрузки имя файла лежит в `originalFilename` — в
      // `filename` там имя куска. Так же это различает `/api/metadata`.
      const chunked = caption['uploadId'] !== undefined && caption['uploadId'] !== null && caption['uploadId'] !== '';
      const key = chunked ? 'originalFilename' : 'filename';
      if (caption[key] !== wantedFilename) {
        caption[key] = wantedFilename;
        changed = true;
      }
    }
    for (const [key, value] of wanted) {
      const current = caption[key];
      if (typeof current === 'string' && current.trim() !== '') continue;
      caption[key] = value;
      changed = true;
    }
    if (!changed) continue;

    const next = stringifyMetadataCaption(caption);
    try {
      // Whichever account authored the message has to be the one editing it.
      await editCaptionWithAnyAccount(groupId, message.id, next);
      edited.push({ ...message, message: next });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      // The caption already says what we wanted it to say.
      if (text.includes('MESSAGE_NOT_MODIFIED')) continue;
      // Ownership will not change with time, so the job should retire rather
      // than spend its retries proving the same thing five times.
      if (text.includes('MESSAGE_AUTHOR_REQUIRED')) {
        throw new Error(`${PERMANENT_PREFIX}Caption: message belongs to another account`);
      }
      throw error;
    }
  }

  if (edited.length > 0) {
    updateCachedMessages(edited as never[]);
    logger.info('Caption updated', { groupId, messages: edited.length });
  }
  return { edited: edited.length, foreign };
}
