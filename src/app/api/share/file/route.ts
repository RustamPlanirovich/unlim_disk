import { NextResponse } from "next/server";
import { createFileShareToken } from "@/lib/shareTokens/storage";
import { getActiveGroupId } from "@/lib/groups/storage";
import { getItemById } from "@/lib/diskIndex/db";

const TTL_OPTIONS: Record<string, number> = {
  "1h":  1 * 60 * 60 * 1000,
  "1d":  1 * 24 * 60 * 60 * 1000,
  "2d":  2 * 24 * 60 * 60 * 1000,
  "7d":  7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};
const DEFAULT_TTL_MS = 1 * 24 * 60 * 60 * 1000;

export async function POST(req: Request) {
  try {
    const { fileId, groupId: bodyGroupId, ttl } = await req.json();
    const parsedFileId = Number(fileId);

    if (!Number.isInteger(parsedFileId)) {
      return NextResponse.json({ error: "Missing fileId" }, { status: 400 });
    }

    const ttlMs = TTL_OPTIONS[ttl] ?? DEFAULT_TTL_MS;
    const groupId = bodyGroupId || getActiveGroupId();

    if (!groupId) {
      return NextResponse.json({ error: "Missing groupId" }, { status: 500 });
    }

    const item = getItemById(groupId, parsedFileId);
    if (!item || item.type !== "file") {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    const shareToken = createFileShareToken(item.path, item.id, groupId, ttlMs);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
