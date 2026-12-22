import { Api } from 'telegram';
import { getTelegramClient, runAcrossSessions } from '@/lib/telegram/client';
import { createLogger } from '@/lib/logger';

const logger = createLogger('message-metadata');

function rpcErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Errors that mean "this account cannot do it, ask another one".
 *
 * MESSAGE_AUTHOR_REQUIRED: only the author may edit, and any account in the pool
 * could have sent the message — nothing records which.
 *
 * CHANNEL_INVALID: the session cannot address the channel — not because the
 * account is not a member, but because a channel needs an access hash and a
 * session only holds hashes for channels it has met. Sessions are primed with
 * `getDialogs` on connect precisely so this does not happen; it stays listed
 * here for the case where priming failed, since an account that cannot resolve
 * the group genuinely cannot perform the edit.
 *
 * MESSAGE_ID_INVALID: Telegram's answer for "this account cannot address that
 * message", which for a message another pooled account posted is the same
 * situation as MESSAGE_AUTHOR_REQUIRED. Giving up on the first account instead
 * of asking the rest is what made caption edits fail wholesale — and the caller
 * that read the failure as "the copy is gone" then deleted 37157 valid index
 * rows, sending the next backup off to re-copy files that were already there.
 * When the message really is absent every account says so and the error still
 * surfaces, just after the pool has been asked.
 */
export function isWrongAccount(error: unknown): boolean {
  const message = rpcErrorMessage(error);
  return message.includes('MESSAGE_AUTHOR_REQUIRED')
    || message.includes('CHANNEL_INVALID')
    || message.includes('MESSAGE_ID_INVALID');
}

/**
 * The caption already says what we were about to write.
 *
 * Telegram treats a no-op edit as an error; for this helper it is the desired
 * state, and treating it as a failure would make a multi-message rewrite
 * impossible to retry — the second attempt would die on the messages the first
 * one had already fixed.
 */
function isAlreadyApplied(error: unknown): boolean {
  return rpcErrorMessage(error).includes('MESSAGE_NOT_MODIFIED');
}

/**
 * The caption can no longer be changed by anyone here: Telegram's 48-hour edit
 * window has closed, or — after every pooled account was tried — none of them
 * is the author. The message still holds the right bytes; only its caption is
 * frozen. The backup treats both the same way (see fileTransfer).
 */
function isFrozenCaption(error: unknown): boolean {
  const message = rpcErrorMessage(error);
  return message.includes('MESSAGE_EDIT_TIME_EXPIRED')
    || message.includes('MESSAGE_AUTHOR_REQUIRED')
    || message.includes('MESSAGE_ID_INVALID');
}

export interface MetadataRewriteResult {
  edited: number;
  /** Messages whose caption could not be changed and was left as it was. */
  frozen: number;
}

/**
 * Editing the metadata carried by the Telegram messages behind an item.
 *
 * A message caption is the durable copy of an item's name, path and owner: the
 * index can be rebuilt from these, so a rename or a move that only touched
 * Postgres would be undone by the next rebuild. Both the shared-space routes and
 * the personal ones need that, and both need to get the chunked case right — one
 * file can be dozens of messages, and missing one leaves the file half renamed.
 */

/** Metadata as stored in a message caption. Unknown keys are preserved. */
export type MessageMetadata = Record<string, unknown>;

// Telegram rejects a media caption longer than this with
// MEDIA_CAPTION_TOO_LONG, counted in UTF-16 code units. A folder is a plain
// text message and gets 4096, but nothing writes a folder caption near either
// limit, so the tighter number is applied everywhere.
const MAX_CAPTION_LENGTH = 1024;

// Caption fields an item can live without, in the order they are given up. A
// rebuild reads filename/path/owner and the chunk fields back to reconstruct
// the drive, so those are never dropped.
const EXPENDABLE_CAPTION_FIELDS = ['coverUrl', 'tags', 'category'] as const;

/**
 * Serialize metadata into a caption Telegram will accept.
 *
 * A description is the one field long enough to blow the limit on its own, and
 * it is never what the file was uploaded with: it arrives later, from metadata
 * enrichment or from someone typing it in. Every writer here — the book caption
 * sync, the metadata/rename/move routes, the backup copier — was handing
 * Telegram whatever the local database held, and a long synopsis turned into
 * MEDIA_CAPTION_TOO_LONG: a failed caption edit for a book that already exists,
 * and a file that never got copied at all for the backup, run after run.
 *
 * Trimming the synopsis costs a caption the local database still holds in full.
 * Not trimming costs the write.
 */
export function stringifyMetadataCaption(value: MessageMetadata): string {
  const meta: MessageMetadata = Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  );
  let caption = JSON.stringify(meta);
  if (caption.length <= MAX_CAPTION_LENGTH) return caption;

  const description = meta['description'];
  if (typeof description === 'string' && description.length > 0) {
    // Longest prefix that still fits. JSON escaping means a character dropped
    // from the description is not always a character off the caption, so each
    // candidate has to be measured rather than computed.
    let low = 0;
    let high = description.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const probe = JSON.stringify({ ...meta, description: `${description.slice(0, mid)}\u2026` });
      if (probe.length <= MAX_CAPTION_LENGTH) low = mid;
      else high = mid - 1;
    }
    if (low > 0) meta['description'] = `${description.slice(0, low)}\u2026`;
    else delete meta['description'];
    caption = JSON.stringify(meta);
    if (caption.length <= MAX_CAPTION_LENGTH) return caption;
  }

  for (const field of EXPENDABLE_CAPTION_FIELDS) {
    if (!(field in meta)) continue;
    delete meta[field];
    caption = JSON.stringify(meta);
    if (caption.length <= MAX_CAPTION_LENGTH) return caption;
  }

  // Only structural fields are left and it still does not fit: nothing here can
  // be given up without corrupting the item, so let Telegram refuse it and say
  // in the log why this one is beyond saving.
  logger.warn('Caption over the limit with nothing expendable left to drop', {
    filename: meta['filename'],
    path: meta['path'],
    length: caption.length,
  });
  return caption;
}

/**
 * Edits one caption with whichever pooled account is able to.
 *
 * For callers that keep their own error handling around the edit — the backup
 * metadata sync and the book caption sync both react to specific RPC errors —
 * and only need the account and peer resolution part.
 */
export async function editCaptionWithAnyAccount(
  groupId: string,
  messageId: number,
  caption: string,
): Promise<void> {
  await runAcrossSessions(
    async sender => {
      const peer = await sender.getInputEntity(groupId);
      return sender.invoke(new Api.messages.EditMessage({ peer, id: messageId, message: caption }));
    },
    isWrongAccount,
    'edit caption',
    groupId,
  );
}

/**
 * Applies `mutate` to the parsed caption of every given message.
 *
 * Unparseable captions are handed to `mutate` as an empty object, so a caller
 * can decide whether to rebuild them or leave them alone. Every key it does not
 * touch survives — which is how `owner` stays put through a rename by an admin
 * who knows nothing about it.
 */
export async function rewriteMessageMetadata(
  groupId: string,
  messageIds: number[],
  mutate: (metadata: MessageMetadata) => void,
): Promise<MetadataRewriteResult> {
  const result: MetadataRewriteResult = { edited: 0, frozen: 0 };
  if (messageIds.length === 0) return result;

  const client = await getTelegramClient();
  const messages = await client.getMessages(groupId, { ids: messageIds });

  for (const message of messages) {
    if (!message) continue;
    let parsed: MessageMetadata = {};
    try {
      if (message.message) {
        const candidate: unknown = JSON.parse(message.message);
        if (candidate && typeof candidate === 'object') parsed = candidate as MessageMetadata;
      }
    } catch {
      parsed = {};
    }

    mutate(parsed);
    const caption = stringifyMetadataCaption(parsed);
    try {
      await runAcrossSessions(
        async sender => {
          // Resolved against the account that will send the edit: `peer` carries
          // an access hash, and only that account's own entity cache has it.
          // Passing the raw group id here is what produced CHANNEL_INVALID from
          // an account that had never resolved the group itself.
          const peer = await sender.getInputEntity(groupId);
          // The raw request rather than `client.editMessage`, which would run the
          // caption through a parse mode — these captions are JSON, and an
          // underscore or an asterisk in a filename would come back mangled.
          return sender.invoke(new Api.messages.EditMessage({ peer, id: message.id, message: caption }));
        },
        isWrongAccount,
        'edit caption',
        groupId,
      );
      result.edited++;
    } catch (error) {
      if (isAlreadyApplied(error)) {
        logger.debug('Caption already as intended', { groupId, messageId: message.id });
      } else if (isFrozenCaption(error)) {
        // Skipped, not fatal. A rename or move of anything older than two days
        // used to fail outright here — with the captions before it already
        // rewritten and the index not updated at all. The index is what the app
        // reads, and the disk.db snapshot carries it through a rebuild.
        result.frozen++;
      } else {
        throw error;
      }
    }
  }

  if (result.frozen > 0) {
    logger.warn('Some captions could not be edited and were left as they were', { groupId, frozen: result.frozen });
  }
  return result;
}

/**
 * Posts the message that *is* a folder, and returns its id and date.
 *
 * A folder has no file behind it — the message is the whole record, which is why
 * its id has to come back to the caller to be stored as the item id.
 */
export async function sendFolderMessage(
  groupId: string,
  metadata: MessageMetadata,
): Promise<{ messageId: number; date: number }> {
  const client = await getTelegramClient();
  const sent = await client.sendMessage(groupId, { message: JSON.stringify(metadata) });

  const raw = sent as unknown as { id?: number; date?: number };
  return {
    messageId: raw.id ?? 0,
    date: raw.date ?? Math.floor(Date.now() / 1000),
  };
}

/**
 * Takes back a folder message that no index row will point at, best effort.
 *
 * Failure is logged rather than thrown: the caller is already answering that
 * the folder was not created, and a stray message is clutter, not damage — a
 * rebuild that finds two folder messages for one place keeps a single row.
 */
export async function deleteFolderMessage(groupId: string, messageId: number): Promise<void> {
  if (messageId <= 0) return;
  try {
    const client = await getTelegramClient();
    await client.deleteMessages(groupId, [messageId], { revoke: true });
  } catch (error) {
    logger.warn('Could not delete an orphaned folder message', {
      groupId,
      messageId,
      message: rpcErrorMessage(error),
    });
  }
}
