import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { Api } from "telegram";

export async function POST(req: Request) {
  try {
    const { id } = await req.json();
    const groupId = process.env.TELEGRAM_GROUP_ID;

    if (!groupId || !id) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const client = await getTelegramClient();

    await client.invoke(
      new Api.messages.DeleteMessages({
        id: [id],
        revoke: true,
      })
    );

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Error deleting file:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
