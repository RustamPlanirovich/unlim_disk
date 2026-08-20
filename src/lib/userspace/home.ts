import { addFolder } from '@/lib/diskIndex/operations';
import { findFolderRow } from '@/lib/diskIndex/db';
import { sendFolderMessage } from '@/lib/drive/messageMetadata';
import { createLogger } from '@/lib/logger';
import { USER_HOME_ROOT, homePathFor } from './paths';

const logger = createLogger('user-home');

/**
 * Makes sure `/home` and `/home/<username>` exist as real folders.
 *
 * They have to be real rows with real Telegram messages behind them, and the
 * reason is which code serves the drive. The listing endpoint asks the database
 * for `path = <folder>` and nothing else; the routine that invents folders it did
 * not find runs only in the in-memory index, which the drive stopped using when
 * listings moved into SQL. So a personal space whose folders were never created
 * is invisible in the drive — including to the admin, who is supposed to see
 * everything in order to back it up. The user's own section finds their files
 * anyway, because it lists by owner, which is what hid the omission.
 *
 * `/home` is left unowned on purpose: it is the shared container, and the drive's
 * visibility rule already hides it from plain users by name. `/home/<username>`
 * carries the owner, so it belongs to that user like everything inside it.
 *
 * Idempotent, and cheap after the first call — two indexed lookups.
 */
export async function ensureHomeFolders(groupId: string, username: string): Promise<void> {
  const homePath = homePathFor(username);
  const rootName = USER_HOME_ROOT.slice(1);

  if (!await findFolderRow(groupId, '/', rootName)) {
    const { messageId, date } = await sendFolderMessage(groupId, {
      type: 'folder',
      name: rootName,
      path: '/',
    });
    await addFolder(groupId, rootName, '/', messageId, date);
    logger.info('Created the personal root folder', { groupId, path: USER_HOME_ROOT });
  }

  if (!await findFolderRow(groupId, USER_HOME_ROOT, username)) {
    const { messageId, date } = await sendFolderMessage(groupId, {
      type: 'folder',
      name: username,
      path: USER_HOME_ROOT,
      owner: username,
    });
    await addFolder(groupId, username, USER_HOME_ROOT, messageId, date, username);
    logger.info('Created a personal home folder', { groupId, path: homePath });
  }
}
