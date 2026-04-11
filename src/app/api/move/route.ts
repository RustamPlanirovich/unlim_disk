import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";

export async function POST(req: Request) {
  try {
    const { id, filename, newPath } = await req.json();
    const groupId = process.env.TELEGRAM_GROUP_ID;

    if (!groupId || !id || !filename || newPath === undefined) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    // The metadata JSON replaces the caption completely.
    // We retain the filename, but change the path to simulate a move.
    const newMetadata = JSON.stringify({ filename, path: newPath });

    await client.invoke(
      new Api.messages.EditMessage({
        peer: groupId,
        id: id,
        message: newMetadata, // changing caption
      })
    );

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Error moving file:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
