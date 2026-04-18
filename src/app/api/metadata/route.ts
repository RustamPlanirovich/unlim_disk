import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/messageCache";

export async function POST(req: Request) {
  try {
    const { id, ids, ...metadata } = await req.json();
    const groupId = process.env.TELEGRAM_GROUP_ID;

    const idsToUpdate = ids || (id ? [id] : []);

    if (!groupId || idsToUpdate.length === 0) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    const messages = await client.getMessages(groupId, { ids: idsToUpdate });
    
    for (const msg of messages) {
      let parsed: any = {};
      try {
        if (msg.message) parsed = JSON.parse(msg.message);
      } catch (e) {}

      // Check if metadata actually changed
      const originalMessage = JSON.stringify(parsed);
      
      // If it's a chunk, "filename" in the form is actually the "originalFilename"
      if (parsed.uploadId && metadata.filename) {
         metadata.originalFilename = metadata.filename;
      }

      Object.assign(parsed, metadata);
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
      } catch (editError: any) {
        // Ignore MESSAGE_NOT_MODIFIED errors (happens when content is the same)
        if (editError.errorMessage?.includes('MESSAGE_NOT_MODIFIED')) {
          console.log(`Message ${msg.id} not modified, skipping`);
        } else {
          throw editError;
        }
      }
    }

    invalidateMessageCache();
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Error updating metadata:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
