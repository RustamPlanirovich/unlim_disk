import { NextRequest, NextResponse } from "next/server";
import { addFavorite, removeFavorite, getFavoriteIds, getFavoriteItems } from "@/lib/diskIndex/db";
import { getActiveGroupId } from "@/lib/groups/storage";
import { getSessionData } from "@/lib/auth/session";
import { canUseSection, getAccessProfile } from "@/lib/auth/access";

export async function GET(req: NextRequest) {
  const groupId = req.nextUrl.searchParams.get("groupId") || getActiveGroupId();
  if (!groupId) return NextResponse.json({ items: [], ids: [] });

  const profile = await getAccessProfile(req);
  if (profile && !canUseSection(profile, 'favorites')) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const cookie = req.cookies.get('ud_session')?.value;
  const sessionData = await getSessionData(cookie);
  const username = sessionData?.username || 'admin';

  const ids = await getFavoriteIds(groupId, username);
  const rows = await getFavoriteItems(groupId, username);

  const items = rows.map((row: any) => {
    if (row.type === "folder") {
      return { id: row.id, type: "folder", name: row.name, path: row.path, date: row.date };
    }
    return {
      id: row.id, type: "file", filename: row.name, size: row.size ?? 0,
      mimeType: row.mime_type ?? "application/octet-stream", date: row.date,
      path: row.path, description: row.description ?? undefined,
      author: row.author ?? undefined, year: row.year ?? undefined,
      coverUrl: row.cover_url ?? undefined, category: row.category ?? undefined,
      isChunked: Boolean(row.is_chunked),
      chunkIds: row.chunk_ids ? JSON.parse(row.chunk_ids) : undefined,
    };
  });

  return NextResponse.json({ items, ids });
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { action, itemId, groupId: bodyGroupId } = body;
  const groupId = bodyGroupId || getActiveGroupId();
  if (!groupId || !itemId || !["add", "remove"].includes(action)) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  const cookie = req.cookies.get('ud_session')?.value;
  const sessionData = await getSessionData(cookie);
  const username = sessionData?.username || 'admin';

  if (action === "add") await addFavorite(groupId, itemId, username);
  else await removeFavorite(groupId, itemId, username);

  return NextResponse.json({ ok: true });
}
