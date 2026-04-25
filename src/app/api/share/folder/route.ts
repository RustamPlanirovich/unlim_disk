import { NextResponse } from "next/server";
import { createShareToken } from "@/lib/shareTokens/storage";
import { getActiveGroupId } from "@/lib/groups/storage";

const TTL_OPTIONS: Record<string, number> = {
  "1h":  1 * 60 * 60 * 1000,
  "1d":  1 * 24 * 60 * 60 * 1000,
  "2d":  2 * 24 * 60 * 60 * 1000,
  "7d":  7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

export async function POST(req: Request) {
  try {
    const { folderPath, groupId: bodyGroupId, ttl } = await req.json();

    if (!folderPath || typeof folderPath !== "string") {
      return NextResponse.json({ error: "Missing folderPath" }, { status: 400 });
    }

    const ttlMs = TTL_OPTIONS[ttl] ?? TTL_OPTIONS["1d"];
    const groupId = bodyGroupId || getActiveGroupId();

    if (!groupId) {
      return NextResponse.json({ error: "Missing groupId" }, { status: 500 });
    }

    const shareToken = createShareToken(folderPath, groupId, ttlMs);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
