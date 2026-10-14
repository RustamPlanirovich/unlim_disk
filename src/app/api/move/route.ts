import { NextResponse, type NextRequest } from "next/server";
import { rewriteMessageMetadata } from "@/lib/drive/messageMetadata";
import { validatePath, validateFilename, validateFolderName, ValidationError } from "@/lib/core/validation";
import { getItemsByIds, moveItems } from "@/lib/diskIndex/operations";
import { relocateFolder } from "@/lib/drive/folderTree";
import { getItemById } from "@/lib/diskIndex/db";
import { requireNamedGroupId } from "@/lib/groups/storage";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { id, ids, filename, newPath, groupId: requestedGroupId } = await req.json();
    // Named and known: the id was taken as given (any string) and otherwise
    // replaced by the active disk — see requireNamedGroupId.
    const groupId = requireNamedGroupId(requestedGroupId);
    if (groupId === null) return NextResponse.json({ error: "groupId is required" }, { status: 400 });
    const idsToMove = ids || (id ? [id] : []);

    if (idsToMove.length === 0 || !filename || newPath === undefined) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const validatedPath = validatePath(newPath);

    // A folder takes its subtree along. Moving only its row — what this route
    // did, and what a WebDAV MOVE of a folder reaches — left the contents under
    // a path no folder answers to.
    const [firstFolder, ...otherFolders] = (await getItemsByIds(groupId, idsToMove)).filter(item => item.type === 'folder');
    if (firstFolder !== undefined) {
      if (otherFolders.length > 0 || idsToMove.length > 1) {
        return NextResponse.json({ error: "Move one folder at a time" }, { status: 400 });
      }
      const folder = await getItemById(groupId, firstFolder.id);
      if (folder?.type !== 'folder') {
        return NextResponse.json({ error: "Folder not found" }, { status: 404 });
      }
      const relocation = await relocateFolder(groupId, folder, validatedPath, validateFolderName(filename));
      if (!relocation.ok) {
        if (relocation.reason === 'into_itself') {
          return NextResponse.json({ error: "Cannot move a folder into itself" }, { status: 400 });
        }
        if (relocation.reason === 'personal_space') {
          return NextResponse.json({ error: "Folders cannot be moved into or out of personal space" }, { status: 400 });
        }
        return NextResponse.json(
          { error: 'too_many_messages', messages: relocation.messages, limit: relocation.limit },
          { status: 400 },
        );
      }
      return NextResponse.json({
        success: true,
        moved: relocation.movedRows,
        frozenCaptions: relocation.frozenCaptions,
      });
    }

    const validatedFilename = validateFilename(filename);
    // Through the shared helper — see the note in the rename route.
    await rewriteMessageMetadata(groupId, idsToMove, metadata => {
      metadata['path'] = validatedPath;
      if (metadata['uploadId'] !== undefined) metadata['originalFilename'] = validatedFilename;
      else metadata['filename'] = validatedFilename;
    });

    await moveItems(groupId, idsToMove, validatedPath, validatedFilename);

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
