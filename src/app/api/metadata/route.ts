import { NextResponse, type NextRequest } from "next/server";
import { isAdminRequest } from "@/lib/auth/access";
import { rewriteMessageMetadata } from "@/lib/drive/messageMetadata";
import { validateMetadata, sanitizeMetadata, ValidationError } from "@/lib/core/validation";
import { requireNamedGroupId } from "@/lib/groups/storage";
import { createLogger } from "@/lib/logger";
import { updateFileMetadata } from "@/lib/diskIndex/db";
import { invalidateDiskIndexCache } from "@/lib/diskIndex/storage";
import { syncBookSearchIndexForIds } from "@/lib/books/indexer";

const logger = createLogger('metadata');

export async function POST(req: NextRequest) {
  try {
    // Same gate as the index write path: only an admin rewrites file metadata.
    if (!await isAdminRequest(req)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id, ids, groupId: requestedGroupId, ...metadata } = await req.json();
    // Same reason as /api/delete: an id without its disk names a different file
    // on every other disk, so an edit to a book on the secondary disk would
    // rewrite an unrelated one on the primary.
    // Required, not defaulted: the drive page never sent it, so the fallback
    // to the active disk is how that rewrite actually happened.
    const groupId = requireNamedGroupId(requestedGroupId);
    if (groupId === null) {
      return NextResponse.json({ error: "groupId is required" }, { status: 400 });
    }

    const idsToUpdate = ids || (id ? [id] : []);

    if (idsToUpdate.length === 0) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    validateMetadata(metadata);
    const sanitizedMetadata = sanitizeMetadata(metadata);

    // Through the shared helper — see the note in the rename route. It edits with
    // whichever pooled account authored the message, which this route could not
    // do on its own: with more than one account in the pool the edit landed on a
    // non-author roughly half the time and came back MESSAGE_AUTHOR_REQUIRED.
    //
    // The selective cache update this replaces is gone with it: the helper
    // invalidates the message cache instead, which is coarser and correct.
    await rewriteMessageMetadata(groupId, idsToUpdate, metadata => {
      // On a chunk the form's "filename" means the name of the whole file.
      if (metadata['uploadId'] !== undefined && sanitizedMetadata['filename']) {
        metadata['originalFilename'] = sanitizedMetadata['filename'];
      }
      Object.assign(metadata, sanitizedMetadata);
    });

    await updateFileMetadata(groupId, idsToUpdate, sanitizedMetadata);
    await syncBookSearchIndexForIds(groupId, idsToUpdate);
    invalidateDiskIndexCache(groupId);

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    logger.error('Error updating metadata', { message: error instanceof Error ? error.message : String(error) });
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
