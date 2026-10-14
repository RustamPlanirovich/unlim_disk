import { NextResponse, type NextRequest } from "next/server";
import { rewriteMessageMetadata } from "@/lib/drive/messageMetadata";
import { validatePath, validateFilename, ValidationError } from "@/lib/core/validation";
import { moveItems } from "@/lib/diskIndex/operations";
import { getActiveGroupId } from "@/lib/groups/storage";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { id, ids, filename, newPath, groupId: requestedGroupId } = await req.json();
    const groupId = typeof requestedGroupId === 'string' && requestedGroupId.trim()
      ? requestedGroupId.trim()
      : getActiveGroupId();
    const idsToMove = ids || (id ? [id] : []);

    if (idsToMove.length === 0 || !filename || newPath === undefined) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const validatedFilename = validateFilename(filename);
    const validatedPath = validatePath(newPath);
    // Through the shared helper — see the note in the rename route.
    await rewriteMessageMetadata(groupId, idsToMove, metadata => {
      metadata['path'] = validatedPath;
      if (metadata['uploadId'] !== undefined) metadata['originalFilename'] = validatedFilename;
      else metadata['filename'] = validatedFilename;
    });

    moveItems(groupId, idsToMove, validatedPath, validatedFilename);

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
