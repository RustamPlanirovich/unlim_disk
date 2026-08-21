import { NextRequest, NextResponse } from "next/server";
import { addFavorite, removeFavorite, getFavoriteIds, getFavoriteItems } from "@/lib/diskIndex/db";
import { getActiveGroupId } from "@/lib/groups/storage";
import { getSessionData } from "@/lib/auth/session";
import { canAccessItem, canUseGroup, canUseSection, defaultGroupIdFor, getAccessProfile } from "@/lib/auth/access";
import { getItemById } from "@/lib/diskIndex/db";

export async function GET(req: NextRequest) {
  const profile = await getAccessProfile(req);
  if (profile && !canUseSection(profile, 'favorites')) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // The default disk follows the caller's grant rather than being the active
  // one unconditionally, so a user who was given only a secondary disk sees
  // their favourites from it.
  const groupId = req.nextUrl.searchParams.get("groupId")
    || (profile ? defaultGroupIdFor(profile) : getActiveGroupId());
  if (!groupId) return NextResponse.json({ items: [], ids: [] });

  // The id may come off the query, so it needs the same grant a listing of that
  // disk needs — the rows below carry names, sizes and paths.
  if (profile && !canUseGroup(profile, groupId)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const cookie = req.cookies.get('ud_session')?.value;
  const sessionData = await getSessionData(cookie);
  const username = sessionData?.username || 'admin';

  const ids = await getFavoriteIds(groupId, username);
  const rows = await getFavoriteItems(groupId, username, {
    viewerUsername: profile && profile.role !== 'admin' ? profile.username : undefined,
  });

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
  const bodyProfile = await getAccessProfile(req);
  const groupId = bodyGroupId || (bodyProfile ? defaultGroupIdFor(bodyProfile) : getActiveGroupId());
  if (!groupId || !itemId || !["add", "remove"].includes(action)) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  const cookie = req.cookies.get('ud_session')?.value;
  const sessionData = await getSessionData(cookie);
  const username = sessionData?.username || 'admin';

  if (action === "add") {
    // A favourite returns the whole item row when the list is read, so adding
    // one has to be gated the same way opening the item is. Without this a user
    // could favourite a guessed id and read back another user's filename, size
    // and path from their own favourites list.
    const profile = bodyProfile;
    const item = profile && canUseGroup(profile, groupId) ? await getItemById(groupId, itemId) : null;
    if (!profile || !item || !canAccessItem(profile, item)) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    await addFavorite(groupId, itemId, username);
  } else {
    // Removal only ever touches this caller's own row, so it needs no gate.
    await removeFavorite(groupId, itemId, username);
  }

  return NextResponse.json({ ok: true });
}
