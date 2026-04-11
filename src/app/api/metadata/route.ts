import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";

export async function POST(req: Request) {
  try {
    const { id, ...metadata } = await req.json();
    const groupId = process.env.TELEGRAM_GROUP_ID;

    if (!groupId || !id) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    // The metadata JSON replaces the caption completely
    const newMetadata = JSON.stringify(metadata);

    await client.invoke(
      new Api.messages.EditMessage({
        peer: groupId,
        id: id,
        message: newMetadata, // changing caption
      })
    );

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Error updating metadata:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
