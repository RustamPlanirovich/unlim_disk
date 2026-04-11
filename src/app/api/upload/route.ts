import { NextResponse } from "next/server";
import { getTelegramClient } from "@/lib/telegram";
import { CustomFile } from "telegram/client/uploads";

export async function POST(req: Request) {
  try {
    const formData = await req.formData();
    const file = formData.get('file') as File;
    const path = formData.get('path') as string || '/';
    const groupId = process.env.TELEGRAM_GROUP_ID;

    if (!file || !groupId) {
      return NextResponse.json({ error: "No file or group ID provided" }, { status: 400 });
    }

    const client = await getTelegramClient();
    
    const chunkMetadataStr = formData.get('chunkMetadata') as string | null;
    
    // Prepare metadata
    let metadataStr = "";
    if (chunkMetadataStr) {
      metadataStr = chunkMetadataStr;
    } else {
      metadataStr = JSON.stringify({ filename: file.name, path });
    }
    
    const buffer = Buffer.from(await file.arrayBuffer());

    const customFile = new CustomFile(file.name, buffer.length, "", buffer);

    await client.sendFile(groupId, {
      file: customFile,
      caption: metadataStr,
      forceDocument: true,
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("Error uploading file:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
