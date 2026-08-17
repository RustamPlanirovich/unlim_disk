import { NextResponse } from "next/server";
import { createFileShareToken } from "@/lib/shareTokens/storage";
import { getActiveGroupId } from "@/lib/groups/storage";
import { getItemById } from "@/lib/diskIndex/db";
import { cookies } from "next/headers";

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

    const cookieStore = await cookies();
    const session = cookieStore.get('ud_session')?.value;
    const { getSessionData, hasLocalConfiguredTelegramSession } = await import("@/lib/auth/session");
    const sessionData = await getSessionData(session);
    const hasLocal = hasLocalConfiguredTelegramSession(req.url);

    let allowedPathsStr = '/';
    let canShare = true;
    let restrictFiles = false;
    let username = 'admin';

    if (!hasLocal && sessionData?.role === 'user') {
      const { getUserByUsername } = await import("@/lib/auth/userDb");
      const user = getUserByUsername(sessionData.username);
      if (!user) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      canShare = user.can_share === 1;
      restrictFiles = user.restrict_files === 1;
      allowedPathsStr = user.allowed_paths;
      username = user.username;
    } else if (!hasLocal && !sessionData) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    } else if (sessionData?.role === 'admin') {
      username = sessionData.username;
    }

    if (!canShare) {
      return NextResponse.json({ error: "Sharing is disabled for your account" }, { status: 403 });
    }

    if (restrictFiles) {
      return NextResponse.json({ error: "Access to files is restricted" }, { status: 403 });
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

    // Verify path access
    const { isPathAllowed } = await import("@/lib/auth/userDb");
    const fileFullPath = item.path === '/' ? `/${item.filename}` : `${item.path}/${item.filename}`;
    if (!isPathAllowed(fileFullPath, allowedPathsStr)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const shareToken = createFileShareToken(item.path, item.id, groupId, ttlMs, username);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
