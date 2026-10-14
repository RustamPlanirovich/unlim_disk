import { findFolderRow } from '@/lib/diskIndex/db';
import { addFolder } from '@/lib/diskIndex/operations';
import { deleteFolderMessage, sendFolderMessage, type MessageMetadata } from './messageMetadata';

export type CreateFolderResult =
  | { ok: true; messageId: number }
  | { ok: false; reason: 'exists' };

/**
 * Creates a folder: its Telegram message, then its index row — unless the place
 * is already taken. Shared by the admin drive and the personal one.
 *
 * The index keeps one live folder per (parent path, name), and the write layer
 * enforces it by quietly dropping an incoming folder row whose place a real
 * folder already holds. That is right for a rebuild, but here the message had
 * already been posted by then: every "create" of a name that existed left a
 * folder message in the group with no row pointing at it, and the caller was
 * told it had succeeded. A lookup is cheap and a message is not, so look first.
 * A placeholder row (a folder implied by a file's path, no message behind it)
 * counts as taken too: it lists like any folder, so to the user it exists.
 *
 * The lookup and the write are separate steps, so two requests for the same new
 * folder can still both pass it. The one whose row did not land then takes its
 * message back, and answers like the lookup would have.
 *
 * `owner` goes into the message as well as the row: a rebuild reads the message
 * back, and a personal folder that lost its owner would resurface in the shared
 * drive.
 */
export async function createFolder(
  groupId: string,
  name: string,
  parentPath: string,
  owner?: string,
): Promise<CreateFolderResult> {
  if (await findFolderRow(groupId, parentPath, name) !== null) {
    return { ok: false, reason: 'exists' };
  }

  const metadata: MessageMetadata = {
    type: 'folder',
    name,
    path: parentPath,
    ...(owner !== undefined ? { owner } : {}),
  };
  const { messageId, date } = await sendFolderMessage(groupId, metadata);
  await addFolder(groupId, name, parentPath, messageId, date, owner);

  // Another row in the place means ours was the one dropped. No row at all is
  // not a lost race — the folder was written and then removed by someone else —
  // and its message is then the trashed folder's, so it stays.
  const placed = await findFolderRow(groupId, parentPath, name);
  if (placed !== null && placed.id !== messageId) {
    await deleteFolderMessage(groupId, messageId);
    return { ok: false, reason: 'exists' };
  }
  return { ok: true, messageId };
}

/** The answer both routes give when the place is taken. */
export function folderExistsMessage(name: string): string {
  return `Папка «${name}» уже существует`;
}
