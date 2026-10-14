import { NextResponse, type NextRequest } from "next/server";
import { invalidateMessageCache } from "@/lib/telegram/messageCache";
import { softRemoveItems, getFolderChildCount, getFolderChildIds } from "@/lib/diskIndex/operations";
import { getItemsByIds } from "@/lib/diskIndex/db";
import { requireNamedGroupId } from "@/lib/groups/storage";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { handleApiError } from "@/lib/api-error";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { id, ids, force, groupId: requestedGroupId } = await req.json();
    // The disk has to come off the request now that a book can live on a
    // secondary one: ids are unique per disk, so deleting id 34551 "on the
    // active disk" would remove a different file entirely. No fallback: the
    // drive used to omit it, and deleted the active disk's file of that id.
    const groupId = requireNamedGroupId(requestedGroupId);
    if (groupId === null) return NextResponse.json({ error: "groupId is required" }, { status: 400 });
    const idsToDelete: number[] = ids || (id ? [id] : []);

    if (idsToDelete.length === 0) {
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

    await softRemoveItems(groupId, allIds);
    invalidateMessageCache();
    notifyUploadCreated(`Moved ${allIds.length} item(s) to trash`, '/', 'delete').catch(() => {});

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error, 'delete POST');
  }
}
