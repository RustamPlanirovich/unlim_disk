import { NextRequest, NextResponse } from "next/server";
import { addFavorite, removeFavorite, getFavoriteIdsByDisk, getFavoriteItems } from "@/lib/diskIndex/db";
import { getActiveGroupId } from "@/lib/groups/storage";
import { getSessionData } from "@/lib/auth/session";
import {
  browsableDisksFor, canAccessItem, canUseGroup, canUseSection, defaultGroupIdFor, getAccessProfile,
} from "@/lib/auth/access";
import { getItemById } from "@/lib/diskIndex/db";

export async function GET(req: NextRequest) {
  const profile = await getAccessProfile(req);
  if (profile && !canUseSection(profile, 'favorites')) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Without an explicit disk the list spans every disk the caller can reach,
  // because that is what the favourites page shows — one list, each row labelled
  // with the disk it is on. Naming a disk narrows it, which is what the drive and
  // the library do when all they need is "which ids here are starred".
  const requestedDisk = req.nextUrl.searchParams.get("groupId");
  if (requestedDisk && profile && !canUseGroup(profile, requestedDisk)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const reachable = profile
    ? browsableDisksFor(profile, { includeBackup: true }).map(disk => disk.id)
    : [getActiveGroupId()].filter(Boolean);
  const scope = requestedDisk ? [requestedDisk] : reachable;
  if (scope.length === 0) return NextResponse.json({ items: [], ids: [], idsByDisk: {}, disks: [] });

  const cookie = req.cookies.get('ud_session')?.value;
  const sessionData = await getSessionData(cookie);
  const username = sessionData?.username || 'admin';

  const idsByDisk = await getFavoriteIdsByDisk(scope, username);
  const rows = await getFavoriteItems(scope, username, {
    viewerUsername: profile && profile.role !== 'admin' ? profile.username : undefined,
  });

  const items = rows.map((row: any) => {
    const groupId = String(row.group_id);
    if (row.type === "folder") {
      return { id: row.id, groupId, type: "folder", name: row.name, path: row.path, date: row.date };
    }
    return {
      id: row.id, groupId, type: "file", filename: row.name, size: row.size ?? 0,
      mimeType: row.mime_type ?? "application/octet-stream", date: row.date,
      path: row.path, description: row.description ?? undefined,
      author: row.author ?? undefined, year: row.year ?? undefined,
      coverUrl: row.cover_url ?? undefined, category: row.category ?? undefined,
      isChunked: Boolean(row.is_chunked),
      chunkIds: row.chunk_ids ? JSON.parse(row.chunk_ids) : undefined,
    };
  });

  // `ids` stays a flat list for the callers that asked about a single disk and
  // only want to know which of its ids are starred. It is the union when several
  // disks are in scope, which is why it must not be used to decide anything then
  // — `idsByDisk` is. The disk names travel once, for the labels.
  const flatIds = Object.values(idsByDisk).flat();
  const disks = profile ? browsableDisksFor(profile, { includeBackup: true }) : [];
  return NextResponse.json({ items, ids: flatIds, idsByDisk, disks });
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
