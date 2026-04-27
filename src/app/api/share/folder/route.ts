import { NextResponse } from "next/server";
import { createShareToken } from "@/lib/shareTokens/storage";
import { getActiveGroupId } from "@/lib/groups/storage";
import { validatePath, ValidationError } from "@/lib/core/validation";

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
    const { folderPath, groupId: bodyGroupId, ttl } = await req.json();

    if (!folderPath || typeof folderPath !== "string") {
      return NextResponse.json({ error: "Missing folderPath" }, { status: 400 });
    }

    const ttlMs = TTL_OPTIONS[ttl] ?? DEFAULT_TTL_MS;
    const groupId = bodyGroupId || getActiveGroupId();

    if (!groupId) {
      return NextResponse.json({ error: "Missing groupId" }, { status: 500 });
    }

    const validatedFolderPath = validatePath(folderPath);
    const shareToken = createShareToken(validatedFolderPath, groupId, ttlMs);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    if (e instanceof ValidationError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
