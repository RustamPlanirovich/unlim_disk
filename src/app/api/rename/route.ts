import { NextResponse, type NextRequest } from "next/server";
import { rewriteMessageMetadata } from "@/lib/drive/messageMetadata";
import { renameItem } from "@/lib/diskIndex/operations";
import { requireNamedGroupId } from "@/lib/groups/storage";
import { loadDiskIndex } from "@/lib/diskIndex/storage";
import { handleApiError } from "@/lib/api-error";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { id, newName, groupId: requestedGroupId } = await req.json();
    const groupId = requireNamedGroupId(requestedGroupId);
    if (groupId === null) {
      return NextResponse.json({ error: "groupId is required" }, { status: 400 });
    }

    if (!id || !newName) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    // For chunked files we need to update all chunk messages
    const index = await loadDiskIndex(groupId);
    const allItems = Object.values(index.items).flat();
    const item = allItems.find(i => i.id === id && i.type === 'file') as any;

    const idsToUpdate: number[] = item?.isChunked && item?.chunkIds?.length
      ? item.chunkIds
      : [id];

    // Through the shared helper: it edits with whichever pooled account authored
    // the message — only the author may — resolves the peer against that account,
    // treats an unchanged caption as success, and leaves every key it was not
    // asked about alone, which is how `owner` survives a rename by an admin.
    await rewriteMessageMetadata(groupId, idsToUpdate, metadata => {
      // A chunk message names the whole file in `originalFilename`; its own
      // `filename` belongs to the part.
      if (metadata['uploadId'] !== undefined) metadata['originalFilename'] = newName;
      else metadata['filename'] = newName;
    });

    renameItem(groupId, id, newName);

    return NextResponse.json({ success: true, newName });
  } catch (error) {
    return handleApiError(error, 'rename POST');
  }
}
