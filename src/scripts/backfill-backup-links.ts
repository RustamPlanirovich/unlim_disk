import "@/lib/env";
import { query } from "@/lib/pg/client";
import { invalidateDiskIndexCache } from "@/lib/diskIndex/storage";
import { loadGroups } from "@/lib/groups/storage";

/**
 * Gives existing copies the link back to the source file they were made from.
 *
 * `sourceMessageId` is what lets a backup recognise a *renamed* file as one it
 * already holds: without it the only test left is path and name, so a rename on
 * the source makes the file look missing, the next run copies it again, and the
 * old-named copy stays in the group forever. One group had 2472 copies of that
 * kind, 5.3 GB of books stored twice under two names.
 *
 * Copies now carry the link in their caption, so a rebuild keeps it — but every
 * copy made before that has none, and its caption cannot be edited once
 * Telegram's 48-hour window has closed. The link is still recoverable from the
 * index: a match on path, name, size and mime type picks out the source file a
 * copy was made from. A folder here can hold several files under one name — the
 * book indexer renames files to the title it reads out of them, and different
 * books arrive at the same one — so where those also share a size and a mime
 * type the match is ambiguous, and either of them is an equally true answer:
 * they are interchangeable for every test the backup makes.
 *
 * Index only — nothing is sent to Telegram and nothing is deleted. Dry run is
 * the default.
 *
 *   tsx src/scripts/backfill-backup-links.ts --group=-100... --source=-100...
 *   tsx src/scripts/backfill-backup-links.ts --group=-100... --source=-100... --apply
 */

// The index snapshot uploaded into every group: infrastructure, not a copy of
// anything on the source.
const INDEX_SNAPSHOT_FILENAME = "disk.db";

const MATCH = `
  t.group_id = $1 AND t.type = 'file' AND t.deleted_at IS NULL
  AND t.name <> '${INDEX_SNAPSHOT_FILENAME}'
  AND t.source_message_id IS NULL
  AND s.group_id = $2 AND s.type = 'file' AND s.deleted_at IS NULL
  AND s.path = t.path AND s.name = t.name
  AND COALESCE(s.size, 0) = COALESCE(t.size, 0)
  AND COALESCE(s.mime_type, '') = COALESCE(t.mime_type, '')
`;

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find(value => value.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const groupId = arg("group");
  const sourceGroupId = arg("source");
  const apply = process.argv.includes("--apply");

  if (!groupId || !sourceGroupId) {
    console.error("Usage: tsx src/scripts/backfill-backup-links.ts --group=<id> --source=<id> [--apply]");
    process.exit(1);
  }
  if (groupId === sourceGroupId) {
    console.error("--group и --source должны быть разными группами");
    process.exit(1);
  }

  const known = loadGroups().groups;
  for (const id of [groupId, sourceGroupId]) {
    if (!known.some(group => group.id === id)) {
      console.error(`Группа ${id} не настроена в приложении`);
      process.exit(1);
    }
  }

  console.log(apply ? "РЕЖИМ: ЗАПИСЬ" : "РЕЖИМ: DRY-RUN (ничего не меняется)");
  console.log(`группа   : ${groupId}`);
  console.log(`источник : ${sourceGroupId}\n`);

  const before = (await query<{ linked: number; total: number }>(
    `SELECT count(*) FILTER (WHERE source_message_id IS NOT NULL) AS linked, count(*) AS total
     FROM items
     WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND name <> $2`,
    [groupId, INDEX_SNAPSHOT_FILENAME]))[0];
  console.log(`строк со связью сейчас : ${before?.linked ?? 0} из ${before?.total ?? 0}`);

  const matched = (await query<{ count: number }>(
    `SELECT count(*) AS count FROM items t JOIN items s ON true WHERE ${MATCH}`,
    [groupId, sourceGroupId]))[0];
  console.log(`можно связать          : ${matched?.count ?? 0}`);

  if (!apply) {
    const sample = await query<{ path: string; name: string; id: number; source_id: number }>(
      `SELECT t.path, t.name, t.id, s.id AS source_id
       FROM items t JOIN items s ON true WHERE ${MATCH}
       ORDER BY t.path, t.name LIMIT 10`,
      [groupId, sourceGroupId]);
    console.log("\nПримеры (первые 10):");
    for (const row of sample) {
      console.log(`  ${row.path}/${row.name}: копия ${row.id} -> источник ${row.source_id}`);
    }
    console.log("\nDry-run окончен. Ничего не изменено.");
    console.log("Записать: добавьте --apply к той же команде.");
    return;
  }

  const updated = await query<{ id: number }>(
    `UPDATE items t
        SET source_group_id = $2, source_message_id = s.id
       FROM items s
      WHERE ${MATCH}
      RETURNING t.id`,
    [groupId, sourceGroupId]);

  invalidateDiskIndexCache(groupId);

  const after = (await query<{ linked: number; total: number }>(
    `SELECT count(*) FILTER (WHERE source_message_id IS NOT NULL) AS linked, count(*) AS total
     FROM items
     WHERE group_id = $1 AND type = 'file' AND deleted_at IS NULL AND name <> $2`,
    [groupId, INDEX_SNAPSHOT_FILENAME]))[0];

  console.log(`\nСвязано строк: ${updated.length}`);
  console.log(`строк со связью теперь: ${after?.linked ?? 0} из ${after?.total ?? 0}`);
  console.log("\nПодписи в Telegram не тронуты: у сообщений старше 48 часов их уже не изменить.");
  console.log("Связь живёт в индексе, и полный ребилд этой группы её снова потеряет —");
  console.log("но копии, сделанные начиная с правки подписей, несут её в самом сообщении.");
}

main().catch(error => {
  console.error("Ошибка:", error instanceof Error ? error.message : error);
  process.exit(1);
});
