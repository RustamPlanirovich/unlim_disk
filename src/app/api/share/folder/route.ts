import { NextResponse } from "next/server";
import { createShareToken } from "@/lib/shareTokens/storage";
import { getActiveGroupId } from "@/lib/groups/storage";
import { validatePath, ValidationError } from "@/lib/core/validation";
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
    const { folderPath, groupId: bodyGroupId, ttl } = await req.json();

    if (!folderPath || typeof folderPath !== "string") {
      return NextResponse.json({ error: "Missing folderPath" }, { status: 400 });
    }

    const cookieStore = await cookies();
    const session = cookieStore.get('ud_session')?.value;
    const { getSessionData, hasLocalConfiguredTelegramSession } = await import("@/lib/auth/session");
    const sessionData = await getSessionData(session);
    const hasLocal = hasLocalConfiguredTelegramSession(req.url);

    let allowedPathsStr = '/';
    let canShare = true;
    let restrictFolders = false;
    let username = 'admin';

    if (!hasLocal && sessionData?.role === 'user') {
      const { getUserByUsername } = await import("@/lib/auth/userDb");
      const user = getUserByUsername(sessionData.username);
      if (!user) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      canShare = user.can_share === 1;
      restrictFolders = user.restrict_folders === 1;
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

    if (restrictFolders) {
      return NextResponse.json({ error: "Access to folders is restricted" }, { status: 403 });
    }

    const validatedFolderPath = validatePath(folderPath);

    // Verify path access
    const { isPathAllowed } = await import("@/lib/auth/userDb");
    if (!isPathAllowed(validatedFolderPath, allowedPathsStr)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const ttlMs = TTL_OPTIONS[ttl] ?? DEFAULT_TTL_MS;
    const groupId = bodyGroupId || getActiveGroupId();

    if (!groupId) {
      return NextResponse.json({ error: "Missing groupId" }, { status: 500 });
    }

    const shareToken = createShareToken(validatedFolderPath, groupId, ttlMs, username);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    if (e instanceof ValidationError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
