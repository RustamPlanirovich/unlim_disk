import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/messageCache";

export async function POST(req: Request) {
  try {
    const { id, ids, filename, newPath } = await req.json();
    const groupId = process.env.TELEGRAM_GROUP_ID;

    const idsToMove = ids || (id ? [id] : []);

    if (!groupId || idsToMove.length === 0 || !filename || newPath === undefined) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    const messages = await client.getMessages(groupId, { ids: idsToMove });
    
    for (const msg of messages) {
      let parsed: any = {};
      try {
        if (msg.message) parsed = JSON.parse(msg.message);
      } catch (e) {
        parsed = { filename };
      }
      
      parsed.path = newPath;
      // Only set filename if it's not a chunk, or if you want to alter the chunk's filename too. 
      // Actually we just retain filename. If it's a chunk, its `originalFilename` might be the one we want to edit.
      if (parsed.uploadId) {
         parsed.originalFilename = filename;
      } else {
         parsed.filename = filename;
      }

      await client.invoke(
        new Api.messages.EditMessage({
          peer: groupId,
          id: msg.id,
          message: JSON.stringify(parsed),
        })
      );
    }

    invalidateMessageCache();
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Error moving file:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
