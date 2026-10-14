import "@/lib/env";
import fs from "fs";
import Database from "better-sqlite3";
import { getTelegramClient } from "@/lib/telegram/client";
import { getDiskMeta, purgeItemsByIds, softDeleteItems } from "@/lib/diskIndex/db";
import { query } from "@/lib/pg/client";
import { backupCurrentDiskDb, invalidateDiskIndexCache } from "@/lib/diskIndex/storage";
import { getFloodWaitSeconds } from "@/lib/telegram/floodWait";
import { loadGroups } from "@/lib/groups/storage";
import { dataPath } from "@/lib/paths";

/**
 * Removes copies a backup group kept under a name the source no longer uses.
 *
 * The book indexer renames files on the source once it reads a real title out
 * of them: `215510.epub` becomes `Почему мы так поступаем....epub`. A backup
 * matches copies by path and name, so after the rename it finds none, calls the
 * file missing, and copies it again — leaving the old-named copy in the group
 * for good. One group had 2093 of those, 6 GB of books stored twice under two
 * names.
 *
 * `dedupe-group.ts` cannot see these: it groups by path and name, and these two
 * copies of one file have different names. What identifies them instead is the
 * source message they were both made from — which is why the *old* name has to
 * come from somewhere. It comes from a pre-rename snapshot of the index: the
 * legacy `disk.db` file, which maps (old path, old name) to the source message
 * id that still exists under its new name today.
 *
 * Nothing is deleted unless all four hold:
 *   - the leftover's own backup link, or failing that the snapshot, maps it to
 *     a source message id — the link wins, because it was written by the copy
 *     itself and the snapshot only remembers a name;
 *   - that source row still exists, under some name;
 *   - the leftover's size and mime type match that source row — the same file,
 *     just an older name for it;
 *   - another copy of that source file is in the group, and is not missing
 *     parts the leftover has. It is found by its backup link, and only for a
 *     copy without one by the source's *current* path, name, size and mime.
 *     That copy is the one being kept, and without it there would be nothing
 *     to keep.
 *
 * Deleting is trash, then Telegram, then purge — see dedupe-group.ts for why a
 * crash between the steps must not leave live rows behind.
 *
 * Dry run is the default. Nothing is deleted without --apply.
 *
 *   tsx src/scripts/prune-renamed-leftovers.ts --group=-100... --source=-100... --snapshot=data/disk.db
 *   tsx src/scripts/prune-renamed-leftovers.ts --group=-100... --source=-100... --snapshot=data/disk.db --apply
 */

// The index snapshot uploaded into every group. A rebuild reads it back as an
// ordinary document, so it shows up looking like a user file. Restoring a group
// depends on it, and it is never this script's business.
const INDEX_SNAPSHOT_FILENAME = "disk.db";

const DELETE_BATCH_SIZE = 100;
const PAUSE_BETWEEN_BATCHES_MS = 1000;
const MAX_FLOOD_WAITS = 20;

interface Row {
  id: number;
  path: string;
  name: string;
  size: number | null;
  mime_type: string | null;
  is_chunked: number | null;
  chunk_ids: string | null;
  source_group_id: string | null;
  source_message_id: number | null;
}

interface Leftover {
  /** The copy under the name the source has moved on from. */
  drop: Row;
  /** Where the source keeps that file now. */
  current: { path: string; name: string };
  sourceId: number;
}

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find(value => value.startsWith(prefix))?.slice(prefix.length);
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** How many parts a row lists; 0 for a file that is not chunked. */
function chunkCountOf(row: Pick<Row, "is_chunked" | "chunk_ids">): number {
  if (!(Number(row.is_chunked) > 0) || typeof row.chunk_ids !== "string" || row.chunk_ids === "") return 0;
  try {
    const ids: unknown = JSON.parse(row.chunk_ids);
    return Array.isArray(ids) ? ids.length : 0;
  } catch {
    return 0;
  }
}

/** Every Telegram message that makes up an item: its parts, or just itself. */
function messageIdsOf(row: Row): number[] {
  if (row.is_chunked && row.chunk_ids) {
    try {
      const ids = JSON.parse(row.chunk_ids) as number[];
      if (Array.isArray(ids) && ids.length > 0) return ids;
    } catch {
      // Falls through to the single-message case: better to delete only the
      // head than to guess at a malformed chunk list.
    }
  }
  return [row.id];
}

function formatBytes(bytes: number): string {
  const units = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

async function plan(
  groupId: string,
  sourceGroupId: string,
  snapshotPath: string,
): Promise<{ leftovers: Leftover[]; unresolved: Row[]; onlyCopy: Row[] }> {
  // Rows in the group that answer to no source file by path and name. Renames
  // are most of them; the rest is what this script refuses to touch.
  const orphans = await query<Row>(`
    SELECT t.id, t.path, t.name, t.size, t.mime_type, t.is_chunked, t.chunk_ids,
           t.source_group_id, t.source_message_id
    FROM items t
    WHERE t.group_id = $1 AND t.type = 'file' AND t.deleted_at IS NULL
      AND t.name <> $3
      AND NOT EXISTS (
        SELECT 1 FROM items s
        WHERE s.group_id = $2 AND s.type = 'file' AND s.deleted_at IS NULL
          AND s.path = t.path AND s.name = t.name
      )
    ORDER BY t.path, t.name
  `, [groupId, sourceGroupId, INDEX_SNAPSHOT_FILENAME]);

  const snapshot = new Database(snapshotPath, { readonly: true });
  const oldName = snapshot.prepare(
    `SELECT id FROM items WHERE group_id = ? AND type = 'file' AND path = ? AND name = ?`,
  );

  const leftovers: Leftover[] = [];
  const unresolved: Row[] = [];
  const onlyCopy: Row[] = [];

  for (const orphan of orphans) {
    // A copy linked to some other source group is not a copy of anything here.
    if (orphan.source_group_id !== null && orphan.source_group_id !== sourceGroupId) {
      unresolved.push(orphan);
      continue;
    }
    const linkedId = orphan.source_group_id === sourceGroupId && orphan.source_message_id !== null
      ? Number(orphan.source_message_id)
      : null;
    const mapped = linkedId !== null
      ? { id: linkedId }
      : oldName.get(sourceGroupId, orphan.path, orphan.name) as { id: number } | undefined;
    if (!mapped) {
      unresolved.push(orphan);
      continue;
    }

    const source = (await query<{ path: string; name: string; size: number | null; mime_type: string | null }>(
      `SELECT path, name, size, mime_type FROM items
       WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND id = $2`,
      [sourceGroupId, mapped.id]))[0];

    // The source row is gone as well: this copy answers to nothing, and it is
    // the last one left. Never this script's call to delete.
    if (!source) {
      unresolved.push(orphan);
      continue;
    }

    // Same bytes under an older name, or a different file that merely used to
    // sit at this path? Only the former is a rename leftover.
    const sameFile = (orphan.size ?? 0) === (source.size ?? 0)
      && (orphan.mime_type ?? '') === (source.mime_type ?? '');
    if (!sameFile) {
      unresolved.push(orphan);
      continue;
    }

    // The copy to keep: one linked to that source file, else a linkless one
    // under its current name. Never the leftover itself.
    const kept = (await query<Pick<Row, "id" | "is_chunked" | "chunk_ids">>(
      `SELECT id, is_chunked, chunk_ids FROM items
       WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND id <> $7
         AND (
           (source_group_id = $6 AND source_message_id = $8)
           OR (
             (source_group_id IS NULL OR source_message_id IS NULL)
             AND path = $2 AND name = $3
             AND COALESCE(size, 0) = COALESCE($4, 0)
             AND COALESCE(mime_type, '') = COALESCE($5, '')
           )
         )
       ORDER BY CASE WHEN source_group_id = $6 AND source_message_id = $8 THEN 0 ELSE 1 END, id
       LIMIT 1`,
      [groupId, source.path, source.name, source.size, source.mime_type, sourceGroupId, orphan.id, mapped.id]))[0];

    // Nothing under the current name yet, so this old-named copy is the only
    // copy in the group. It stays until a backup run has made the new one. The
    // same when the other copy has fewer parts than this one: that is an
    // interrupted copy, and deleting the whole one in its favour loses the file.
    const shorter = kept !== undefined && Number(orphan.is_chunked) > 0 && Number(kept.is_chunked) > 0
      && chunkCountOf(kept) < chunkCountOf(orphan);
    if (kept === undefined || shorter) {
      onlyCopy.push(orphan);
      continue;
    }

    leftovers.push({ drop: orphan, current: { path: source.path, name: source.name }, sourceId: mapped.id });
  }

  snapshot.close();
  return { leftovers, unresolved, onlyCopy };
}

/**
 * Teach the client which channel this id refers to.
 *
 * A process that has just signed in has an empty entity cache and cannot
 * resolve a channel from a bare id — Telegram answers CHANNEL_INVALID even for
 * a group the account belongs to. Listing dialogs fills the cache.
 */
async function warmUpEntity(client: any, groupId: string): Promise<void> {
  try {
    await client.getEntity(groupId);
    return;
  } catch {
    console.log("Прогреваю кэш диалогов...");
  }
  await client.getDialogs({});
  await client.getEntity(groupId);
}

async function deleteMessages(client: any, groupId: string, ids: number[]): Promise<void> {
  let floodWaits = 0;

  for (let i = 0; i < ids.length; i += DELETE_BATCH_SIZE) {
    const batch = ids.slice(i, i + DELETE_BATCH_SIZE);

    for (;;) {
      try {
        // Not channels.DeleteMessages: a storage group may be a plain chat
        // rather than a supergroup, and that RPC only accepts channels. The
        // high-level helper picks the right one for whichever it is.
        await client.deleteMessages(groupId, batch, { revoke: true });
        break;
      } catch (error) {
        const wait = getFloodWaitSeconds(error);
        if (wait === null) throw error;
        if (++floodWaits > MAX_FLOOD_WAITS) {
          throw new Error(`Giving up after ${MAX_FLOOD_WAITS} FLOOD_WAITs`);
        }
        console.log(`  FLOOD_WAIT ${wait}s, ждём...`);
        await sleep((wait + 2) * 1000);
      }
    }

    console.log(`  удалено ${Math.min(i + DELETE_BATCH_SIZE, ids.length)}/${ids.length} сообщений`);
    await sleep(PAUSE_BETWEEN_BATCHES_MS);
  }
}

async function main(): Promise<void> {
  const groupId = arg("group");
  const sourceGroupId = arg("source");
  const snapshotPath = arg("snapshot") ?? dataPath("disk.db");
  const apply = process.argv.includes("--apply");

  if (!groupId || !sourceGroupId) {
    console.error("Usage: tsx src/scripts/prune-renamed-leftovers.ts --group=<id> --source=<id> [--snapshot=<path>] [--apply]");
    process.exit(1);
  }
  if (groupId === sourceGroupId) {
    console.error("--group и --source должны быть разными группами");
    process.exit(1);
  }
  if (!fs.existsSync(snapshotPath)) {
    console.error(`Снапшот ${snapshotPath} не найден: без него старые имена восстановить нечем`);
    process.exit(1);
  }

  const known = loadGroups().groups;
  for (const id of [groupId, sourceGroupId]) {
    if (!known.some(group => group.id === id)) {
      console.error(`Группа ${id} не настроена в приложении`);
      process.exit(1);
    }
  }

  console.log(apply ? "РЕЖИМ: УДАЛЕНИЕ" : "РЕЖИМ: DRY-RUN (ничего не удаляется)");
  console.log(`группа   : ${groupId}`);
  console.log(`источник : ${sourceGroupId}`);
  console.log(`снапшот  : ${snapshotPath}\n`);

  const { leftovers, unresolved, onlyCopy } = await plan(groupId, sourceGroupId, snapshotPath);

  const messageIds = leftovers.flatMap(entry => messageIdsOf(entry.drop));
  const freed = leftovers.reduce((sum, entry) => sum + (entry.drop.size ?? 0), 0);

  // A message belonging to something we are keeping must never be on the delete
  // list. It cannot happen by construction; the check costs nothing next to
  // being wrong.
  const protectedIds = new Set<number>();
  for (const row of [...unresolved, ...onlyCopy]) for (const id of messageIdsOf(row)) protectedIds.add(id);
  const indexMessageId = (await getDiskMeta(groupId))?.indexMessageId;
  if (indexMessageId) protectedIds.add(indexMessageId);

  const collisions = messageIds.filter(id => protectedIds.has(id));
  if (collisions.length > 0) {
    console.error(`ОТМЕНА: ${collisions.length} сообщений одновременно и в списке на удаление, и среди сохраняемых.`);
    console.error(`Первые: ${collisions.slice(0, 10).join(", ")}`);
    process.exit(1);
  }

  console.log(`след переименований (удалить)      : ${leftovers.length}`);
  console.log(`сообщений к удалению               : ${messageIds.length}`);
  console.log(`освободится                        : ${formatBytes(freed)}`);
  console.log(`единственная копия, оставлено      : ${onlyCopy.length}`);
  console.log(`не опознано по снапшоту, оставлено : ${unresolved.length}\n`);

  const reportPath = dataPath(`renamed-leftovers-${groupId.replace(/[^\d-]/g, "")}-${apply ? "applied" : "dryrun"}.json`);
  fs.writeFileSync(reportPath, JSON.stringify({
    groupId,
    sourceGroupId,
    snapshotPath,
    apply,
    summary: {
      leftoversToDelete: leftovers.length,
      messagesToDelete: messageIds.length,
      bytesFreed: freed,
      onlyCopyKept: onlyCopy.length,
      unresolvedKept: unresolved.length,
    },
    deletions: leftovers.map(entry => ({
      dropId: entry.drop.id,
      dropIds: messageIdsOf(entry.drop),
      oldName: `${entry.drop.path}/${entry.drop.name}`,
      currentName: `${entry.current.path}/${entry.current.name}`,
      sourceId: entry.sourceId,
      size: entry.drop.size,
    })),
    onlyCopy: onlyCopy.map(row => ({ id: row.id, path: row.path, name: row.name, size: row.size })),
    unresolved: unresolved.map(row => ({ id: row.id, path: row.path, name: row.name, size: row.size })),
  }, null, 2), "utf-8");
  console.log(`отчёт: ${reportPath}\n`);

  console.log("Примеры (первые 10):");
  for (const entry of leftovers.slice(0, 10)) {
    console.log(`  удалить ${entry.drop.id}: ${entry.drop.path}/${entry.drop.name}`);
    console.log(`    оставить под текущим именем: ${entry.current.path}/${entry.current.name}`);
  }

  if (!apply) {
    console.log("\nDry-run окончен. Ничего не изменено.");
    console.log("Запустить удаление: добавьте --apply к той же команде.");
    return;
  }

  if (messageIds.length === 0) {
    console.log("\nУдалять нечего.");
    return;
  }

  const client = await getTelegramClient();
  await warmUpEntity(client, groupId);

  const dropIds = leftovers.map(entry => entry.drop.id);
  // Trash first: a crash after this leaves rows nothing lists or counts as a
  // copy, instead of live rows pointing at deleted messages.
  console.log("\nПеремещаю следы переименований в корзину индекса...");
  await softDeleteItems(groupId, dropIds, Date.now());
  invalidateDiskIndexCache(groupId);

  console.log(`Удаляю ${messageIds.length} сообщений из Telegram...`);
  await deleteMessages(client, groupId, messageIds);

  console.log("Чищу индекс...");
  await purgeItemsByIds(groupId, dropIds);
  invalidateDiskIndexCache(groupId);

  console.log("Выгружаю обновлённый снапшот disk.db...");
  await backupCurrentDiskDb(groupId);

  console.log(`\nГотово. Удалено копий: ${leftovers.length}, освобождено ${formatBytes(freed)}.`);
}

main().catch(error => {
  console.error("Ошибка:", error instanceof Error ? error.message : error);
  process.exit(1);
});
