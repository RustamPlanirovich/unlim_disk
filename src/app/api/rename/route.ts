import { NextResponse, type NextRequest } from "next/server";
import { rewriteMessageMetadata } from "@/lib/drive/messageMetadata";
import { renameItem } from "@/lib/diskIndex/operations";
import { requireNamedGroupId } from "@/lib/groups/storage";
import { getItemById } from "@/lib/diskIndex/db";
import { relocateFolder } from "@/lib/drive/folderTree";
import { validateFilename, validateFolderName } from "@/lib/core/validation";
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

    const item = await getItemById(groupId, Number(id));
    if (!item) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    // A folder's name lives in `name`, not `filename`, and in the paths of
    // everything under it.
    if (item.type === 'folder') {
      const relocation = await relocateFolder(groupId, item, item.path, validateFolderName(String(newName)));
      if (!relocation.ok) {
        if (relocation.reason === 'too_many_messages') {
          return NextResponse.json({ error: 'too_many_messages', messages: relocation.messages, limit: relocation.limit }, { status: 400 });
        }
        return NextResponse.json({ error: 'This folder cannot be renamed here' }, { status: 400 });
      }
      return NextResponse.json({ success: true, newName });
    }

    const validatedName = validateFilename(String(newName));
    // For chunked files we need to update all chunk messages
    const idsToUpdate: number[] = item.isChunked === true && item.chunkIds?.length
      ? item.chunkIds
      : [item.id];

    // Through the shared helper: it edits with whichever pooled account authored
    // the message — only the author may — resolves the peer against that account,
    // treats an unchanged caption as success, and leaves every key it was not
    // asked about alone, which is how `owner` survives a rename by an admin.
    await rewriteMessageMetadata(groupId, idsToUpdate, metadata => {
      // A chunk message names the whole file in `originalFilename`; its own
      // `filename` belongs to the part.
      if (metadata['uploadId'] !== undefined) metadata['originalFilename'] = validatedName;
      else metadata['filename'] = validatedName;
    });

    await renameItem(groupId, item.id, validatedName);

    return NextResponse.json({ success: true, newName: validatedName });
  } catch (error) {
    return handleApiError(error, 'rename POST');
  }
}
