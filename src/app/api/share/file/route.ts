import { NextResponse, type NextRequest } from "next/server";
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

export async function POST(req: NextRequest) {
  try {
    const { fileId, groupId: bodyGroupId, ttl } = await req.json();
    const parsedFileId = Number(fileId);

    if (!Number.isInteger(parsedFileId)) {
      return NextResponse.json({ error: "Missing fileId" }, { status: 400 });
    }

    const session = req.cookies.get('ud_session')?.value;
    const { getSessionData, hasLocalConfiguredTelegramSession } = await import("@/lib/auth/session");
    const sessionData = await getSessionData(session);
    const hasLocal = hasLocalConfiguredTelegramSession(req.url);

    let canShare = true;
    let username = 'admin';

    if (!hasLocal && sessionData?.role === 'user') {
      const { getUserByUsername } = await import("@/lib/auth/userDb");
      const user = getUserByUsername(sessionData.username);
      if (!user) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      canShare = user.can_share === 1;
      username = user.username;
    } else if (!hasLocal && !sessionData) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    } else if (sessionData?.role === 'admin') {
      username = sessionData.username;
    }

    if (!canShare) {
      return NextResponse.json({ error: "Sharing is disabled for your account" }, { status: 403 });
    }

    const ttlMs = TTL_OPTIONS[ttl] ?? DEFAULT_TTL_MS;
    const groupId = bodyGroupId || getActiveGroupId();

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
    const { getAccessProfile, canAccessItem, canUseGroup } = await import("@/lib/auth/access");
    const profile = await getAccessProfile(req);
    if (!profile || !canUseGroup(profile, groupId) || !canAccessItem(profile, item)) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    const shareToken = createFileShareToken(item.path, item.id, groupId, ttlMs, username);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
