import { NextResponse, type NextRequest } from "next/server";
import { createFileShareToken } from "@/lib/shareTokens/storage";
import { canAccessItem, canUseGroup, defaultGroupIdFor, requireProfile } from "@/lib/auth/access";
import { getItemById } from "@/lib/diskIndex/db";

const TTL_OPTIONS: Record<string, number> = {
  "1h":  1 * 60 * 60 * 1000,
  "1d":  1 * 24 * 60 * 60 * 1000,
  "2d":  2 * 24 * 60 * 60 * 1000,
  "7d":  7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};
const DEFAULT_TTL_MS = 1 * 24 * 60 * 60 * 1000;

export async function POST(req: NextRequest) {
  try {
    const { fileId, groupId: bodyGroupId, ttl } = await req.json();
    const parsedFileId = Number(fileId);

    if (!Number.isInteger(parsedFileId)) {
      return NextResponse.json({ error: "Missing fileId" }, { status: 400 });
    }

    const guard = await requireProfile(req);
    if (!guard.ok) return guard.response;
    const profile = guard.profile;
    const username = profile.username;

    if (profile.role !== 'admin' && !profile.canShare) {
      return NextResponse.json({ error: "Sharing is disabled for your account" }, { status: 403 });
    }

    const ttlMs = TTL_OPTIONS[ttl] ?? DEFAULT_TTL_MS;
    const groupId = bodyGroupId || defaultGroupIdFor(profile);

    if (!groupId) {
      return NextResponse.json({ error: "Missing groupId" }, { status: 500 });
    }

    const item = await getItemById(groupId, parsedFileId);
    if (!item || item.type !== "file") {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    // Verify access to this particular file.
    //
    // A share token is public, so this is the highest-consequence gate in the
    // app: the inline path check it replaces let a plain user with a blank
    // `allowed_paths` — the default for a new account — mint a public link to
    // any file id, another user's personal file included. `canAccessItem` knows
    // about ownership, so it is used rather than copied.
    if (!canUseGroup(profile, groupId) || !canAccessItem(profile, item)) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    const shareToken = createFileShareToken(item.path, item.id, groupId, ttlMs, username);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
