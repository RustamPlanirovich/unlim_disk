import "@/lib/env";
import { ensureFolderRowsForPaths, listRequiredFolderPaths } from "@/lib/diskIndex/db";
import { invalidateDiskIndexCache } from "@/lib/diskIndex/storage";

/**
 * Даёт строку-папку каждому пути, по которому в группе лежат файлы.
 *
 * Диск перечисляет каталог запросом `WHERE path = ?`, поэтому папка, для которой
 * никто не записал строку, не появляется в списке родителя — и все файлы под ней
 * недостижимы, хотя их строки на месте. Бэкап писал копии именно так: 1416 копий
 * легли в двадцать папок, строк-папок было две, и восемнадцать папок файлов
 * пропали из вида в целевой группе.
 *
 * Раннер теперь создаёт эти строки сам, так что следующий запуск бэкапа починит
 * группу и без скрипта. Скрипт — чтобы не ждать запуска.
 *
 * Запуск: npx tsx src/scripts/repair-folder-rows.ts -1005299108690 [ещё группы...]
 */
async function main(): Promise<void> {
  const groupIds = process.argv.slice(2).filter(Boolean);
  if (groupIds.length === 0) {
    console.error("Укажите id групп: npx tsx src/scripts/repair-folder-rows.ts <groupId> [...]");
    process.exit(1);
  }

  for (const groupId of groupIds) {
    const paths = await listRequiredFolderPaths(groupId);
    const created = await ensureFolderRowsForPaths(groupId, paths);
    if (created > 0) invalidateDiskIndexCache(groupId);
    console.log(`${groupId}: путей ${paths.length}, создано строк-папок ${created}`);
  }
}

main().catch(error => {
  console.error("Ошибка:", error instanceof Error ? error.message : error);
  process.exit(1);
});
