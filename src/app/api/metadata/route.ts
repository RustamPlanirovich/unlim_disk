import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram/client";
import { Api } from "telegram";
import { updateCachedMessages } from "@/lib/telegram/messageCache";
import { validateMetadata, sanitizeMetadata, ValidationError } from "@/lib/core/validation";
import { getActiveGroupId } from "@/lib/groups/storage";
import { createLogger } from "@/lib/logger";
import { updateFileMetadata } from "@/lib/diskIndex/db";
import { invalidateDiskIndexCache } from "@/lib/diskIndex/storage";
import { syncBookSearchIndexForIds } from "@/lib/books/indexer";

const logger = createLogger('metadata');

export async function POST(req: Request) {
  try {
    const { id, ids, ...metadata } = await req.json();
    const groupId = getActiveGroupId();

    const idsToUpdate = ids || (id ? [id] : []);

    if (idsToUpdate.length === 0) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    validateMetadata(metadata);
    const sanitizedMetadata = sanitizeMetadata(metadata);

    const client = await getTelegramClient();

    const messages = await client.getMessages(groupId, { ids: idsToUpdate });
    const updatedMessages: any[] = [];

    for (const msg of messages) {
      let parsed: any = {};
      try {
        if (msg.message) parsed = JSON.parse(msg.message);
      } catch (e) {}

      // Check if metadata actually changed
      const originalMessage = JSON.stringify(parsed);

      // If it's a chunk, "filename" in the form is actually the "originalFilename"
      if (parsed.uploadId && sanitizedMetadata['filename']) {
         sanitizedMetadata['originalFilename'] = sanitizedMetadata['filename'];
      }

      Object.assign(parsed, sanitizedMetadata);
      const newMessage = JSON.stringify(parsed);

      // Skip if nothing changed
      if (originalMessage === newMessage) {
        continue;
      }

      try {
        await client.invoke(
          new Api.messages.EditMessage({
            peer: groupId,
            id: msg.id,
            message: newMessage,
          })
        );

        // Create updated message object for cache
        const updatedMsg = { ...msg, message: newMessage };
        updatedMessages.push(updatedMsg);
      } catch (editError) {
        // Ignore MESSAGE_NOT_MODIFIED errors (happens when content is the same)
        const errorMessage = editError instanceof Error ? editError.message : String(editError);
        if (errorMessage.includes('MESSAGE_NOT_MODIFIED')) {
          logger.info(`Message ${msg.id} not modified, skipping`);
        } else {
          throw editError;
        }
      }
    }

    // Update only the modified messages in cache instead of invalidating everything
    if (updatedMessages.length > 0) {
      updateCachedMessages(updatedMessages);
    }

    updateFileMetadata(groupId, idsToUpdate, sanitizedMetadata);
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
