import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";
import { invalidateMessageCache } from "@/lib/messageCache";

export async function POST(req: Request) {
  try {
    const { name, path = '/' } = await req.json();
    const groupId = process.env.TELEGRAM_GROUP_ID;

    if (!groupId || !name) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    const metadata = JSON.stringify({ type: "folder", name, path });

    // Send a regular text message to act as a folder
    await client.invoke(
      new Api.messages.SendMessage({
        peer: groupId,
        message: metadata,
      })
    );

    invalidateMessageCache();
    return NextResponse.json({ success: true, folder: { name, path } });
  } catch (error: any) {
    console.error("Error creating folder:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
