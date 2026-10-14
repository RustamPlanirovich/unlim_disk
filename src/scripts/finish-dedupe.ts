import "@/lib/env";
import fs from "fs";
import { purgeItemsByIds } from "@/lib/diskIndex/db";
import { backupCurrentDiskDb, invalidateDiskIndexCache } from "@/lib/diskIndex/storage";
import { getTelegramClient } from "@/lib/telegram/client";

/**
 * Completes a dedupe run that deleted its messages from Telegram but failed
 * before it could clear the matching index rows.
 *
 * Since dedupe-group.ts trashes the rows before it deletes any message, such a
 * run leaves them in the trash rather than live, and the trash purge would get
 * to them in thirty days; this does it now. Reports written before that change
 * describe rows that may still be live, and are handled the same way.
 *
 * Reads the report the dedupe script wrote, drops exactly the ids it recorded,
 * and uploads a fresh snapshot. Re-running it is harmless: the rows are already
 * gone the second time.
 *
 *   tsx src/scripts/finish-dedupe.ts --report=<path> --group=<id>
 */

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find(value => value.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const reportPath = arg("report");
  const groupId = arg("group");

  if (!reportPath || !groupId) {
    console.error("Usage: tsx src/scripts/finish-dedupe.ts --report=<path> --group=<id>");
    process.exit(1);
  }

  const report = JSON.parse(fs.readFileSync(reportPath, "utf-8")) as {
    groupId: string;
    // `keepIds` since a group may keep several copies (or none, when a linked
    // copy elsewhere covers it); older reports carry `keepId` alone.
    deletions: Array<{ keepId: number | null; keepIds?: number[]; dropIds: number[] }>;
  };

  if (report.groupId !== groupId) {
    console.error(`Отчёт относится к группе ${report.groupId}, а указана ${groupId}`);
    process.exit(1);
  }

  const dropIds = report.deletions.flatMap(entry => entry.dropIds);
  const keepIds = new Set(report.deletions.flatMap(entry =>
    entry.keepIds ?? (entry.keepId === null ? [] : [entry.keepId])));
  const collisions = dropIds.filter(id => keepIds.has(id));

  if (collisions.length > 0) {
    console.error(`ОТМЕНА: ${collisions.length} id одновременно в списках keep и drop`);
    process.exit(1);
  }

  console.log(`группа        : ${groupId}`);
  console.log(`строк к чистке: ${dropIds.length}`);

  await purgeItemsByIds(groupId, dropIds);
  invalidateDiskIndexCache(groupId);
  console.log("индекс очищен");

  // A cold process cannot resolve a group from a bare id, so the upload below
  // would fail with CHANNEL_INVALID. Listing dialogs fills the entity cache.
  const client = await getTelegramClient();
  try {
    await client.getEntity(groupId);
  } catch {
    console.log("прогреваю кэш диалогов...");
    await client.getDialogs({});
    await client.getEntity(groupId);
  }

  console.log("выгружаю снапшот disk.db...");
  await backupCurrentDiskDb(groupId);
  console.log("готово");
}

main().catch(error => {
  console.error("Ошибка:", error instanceof Error ? error.message : error);
  process.exit(1);
});
