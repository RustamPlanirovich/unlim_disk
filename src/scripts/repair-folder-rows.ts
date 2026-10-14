import "@/lib/env";
import { ensureGroupFolderRows } from "@/lib/diskIndex/db";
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
 * Теперь каждая запись в индекс сама создаёт недостающие папки, а раннер бэкапа
 * ещё и чинит целевую группу целиком. Скрипт — для групп, испорченных раньше,
 * чтобы не ждать запуска. Папка из корзины, под которой лежат живые файлы,
 * возвращается из корзины, а не создаётся рядом второй.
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
    const { created, revived } = await ensureGroupFolderRows(groupId);
    if (created > 0 || revived > 0) invalidateDiskIndexCache(groupId);
    console.log(`${groupId}: создано строк-папок ${created}, возвращено из корзины ${revived}`);
  }
}

main().catch(error => {
  console.error("Ошибка:", error instanceof Error ? error.message : error);
  process.exit(1);
});
