import { NextResponse } from "next/server";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { softRemoveItems, getFolderChildCount, getFolderChildIds } from "@/lib/diskIndex/operations";
import { getItemsByIds } from "@/lib/diskIndex/db";
import { getActiveGroupId } from "@/lib/groups/storage";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { handleApiError } from "@/lib/api-error";

export async function POST(req: Request) {
  try {
    const { id, ids, force } = await req.json();
    const groupId = getActiveGroupId();
    const idsToDelete: number[] = ids || (id ? [id] : []);

    if (!groupId || idsToDelete.length === 0) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const items = await getItemsByIds(groupId, idsToDelete);
    const folders = items.filter(i => i.type === 'folder');

    if (!force && folders.length > 0) {
      let childCount = 0;
      for (const folder of folders) {
        const folderPath = folder.path === '/' ? `/${folder.name}` : `${folder.path}/${folder.name}`;
        childCount += await getFolderChildCount(groupId, folderPath);
      }
      if (childCount > 0) {
        return NextResponse.json({ error: 'folder_not_empty', childCount }, { status: 400 });
      }
    }

    let allIds = [...idsToDelete];
    if (force && folders.length > 0) {
      for (const folder of folders) {
        const folderPath = folder.path === '/' ? `/${folder.name}` : `${folder.path}/${folder.name}`;
        const childIds = await getFolderChildIds(groupId, folderPath);
        allIds.push(...childIds);
      }
      allIds = [...new Set(allIds)];
    }

    softRemoveItems(groupId, allIds);
    invalidateMessageCache();
    notifyUploadCreated(`Moved ${allIds.length} item(s) to trash`, '/', 'delete').catch(() => {});

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error, 'delete POST');
  }
}
