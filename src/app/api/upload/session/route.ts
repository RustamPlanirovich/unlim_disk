import { NextResponse } from "next/server";
import { getSession } from "@/lib/upload/chunkSessions";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const uploadId = searchParams.get("uploadId");
    if (!uploadId) {
      return NextResponse.json({ error: "uploadId required" }, { status: 400 });
    }

    const session = getSession(uploadId);
    if (!session) {
      return NextResponse.json({ exists: false });
    }

    const uploadedChunkIndexes = Object.keys(session.chunkMessageIds).map(Number);

    return NextResponse.json({
      exists: true,
      uploadId: session.uploadId,
      filename: session.filename,
      path: session.path,
      totalChunks: session.totalChunks,
      receivedChunks: uploadedChunkIndexes.length,
      uploadedChunkIndexes,
      status: session.status,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
