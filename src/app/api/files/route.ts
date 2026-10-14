import { NextResponse, type NextRequest } from "next/server";
import { ensureDiskIndexReady } from "@/lib/diskIndex/storage";
import {
  countFolderItems,
  getFolderStats,
  getGroupTotals,
  listAllPaths,
  listFolderItems,
  listGroupItems,
} from "@/lib/diskIndex/db";
import { getActiveGroupId, loadGroups } from "@/lib/groups/storage";
import { isGroupAllowed } from "@/lib/auth/groupAccess";
import { canUseSection, defaultGroupIdForGrant, getAccessProfile } from "@/lib/auth/access";
import { validatePath, validateSearchQuery, ValidationError } from "@/lib/core/validation";
import type { DiskIndexItem } from "@/lib/diskIndex/types";
import { matchesDiskIndexSearch } from "@/lib/search/search";

function getActiveGroupIdOrEmpty(): string {
  try {
    return getActiveGroupId();
  } catch {
    return '';
  }
}

// Enough to fill any first screen; the rest streams in as the user scrolls.
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 1000;

async function searchDiskIndex(
  groupId: string,
  query: string,
  viewerUsername: string | undefined,
): Promise<DiskIndexItem[]> {
  return (await listGroupItems(groupId, { viewerUsername })).filter(item => matchesDiskIndexSearch(item, query));
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const targetPath = validatePath(searchParams.get('path') || '/');
    const searchQuery = validateSearchQuery(searchParams.get('search') || '');

    // A missing session used to fall through to the admin's unrestricted view,
    // for the WebDAV process's sake. That process is now recognised by its
    // secret in getAccessProfile, so no session means no listing.
    const profile = await getAccessProfile(req);
    if (!profile) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const isAdmin = profile.role === 'admin';

    // This endpoint backs the drive tab; without that section the user has no
    // business listing folders here, whatever their path ACL says.
    if (!canUseSection(profile, 'drive')) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const allowedPathsStr = isAdmin ? '/' : profile.allowedPaths;
    const allowedGroupsStr = isAdmin ? '' : profile.allowedGroups;
    const restrictFiles = !isAdmin && profile.restrictFiles;
    const restrictFolders = !isAdmin && profile.restrictFolders;

    // Who this listing is for, decided once and passed to every query below.
    // `undefined` means an unrestricted read: the admin, and the local bypass.
    // Anyone else sees the shared space only — their own files are served by
    // the personal section, not by the shared drive.
    const viewerUsername = isAdmin ? undefined : profile.username;

    const { isPathAllowed } = await import("@/lib/auth/userDb");
    if (!isPathAllowed(targetPath, allowedPathsStr)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Without an explicit disk, a plain user gets the one they are meant to
    // land on rather than the active one unconditionally — see
    // defaultGroupIdForGrant.
    const groupId = searchParams.get('groupId')
      || (viewerUsername ? defaultGroupIdForGrant(allowedGroupsStr) : getActiveGroupId());
    if (!groupId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // A disk id off the query used to be taken as given. It is its own
    // namespace of paths and message ids, so neither the path ACL above nor the
    // per-item checks below say anything about it: passing another group's id
    // was enough to list that disk with this disk's ACL applied to it. And an
    // id belonging to no configured group at all sent the indexer off to read
    // an arbitrary Telegram chat.
    if (!loadGroups().groups.some(group => group.id === groupId)) {
      return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
    }
    if (viewerUsername && !isGroupAllowed(groupId, allowedGroupsStr, getActiveGroupIdOrEmpty())) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Page size caps how much the first paint has to wait for. `limit=0` means
    // "everything", which keeps older callers working unchanged.
    const limitParam = Number(searchParams.get('limit') ?? DEFAULT_PAGE_SIZE);
    const offsetParam = Number(searchParams.get('offset') ?? 0);
    const limit = Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(Math.floor(limitParam), MAX_PAGE_SIZE)
      : 0;
    const offset = Number.isFinite(offsetParam) && offsetParam > 0 ? Math.floor(offsetParam) : 0;

    await ensureDiskIndexReady(groupId);

    const getItemPath = (item: DiskIndexItem) => {
      if (item.type === 'folder') {
        return item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
      } else {
        return item.path === '/' ? `/${item.filename}` : `${item.path}/${item.filename}`;
      }
    };

    const applyAcl = (items: DiskIndexItem[]) => items.filter(item => {
      if (restrictFiles && item.type === 'file') return false;
      if (restrictFolders && item.type === 'folder') return false;
      return isPathAllowed(getItemPath(item), allowedPathsStr);
    });

    const unrestricted = !restrictFiles && !restrictFolders && allowedPathsStr === '/';

    let pageItems: DiskIndexItem[];
    let matchedCount: number;

    if (searchQuery) {
      // Search still has to consider every row, so it is read once and paged in
      // memory. Only the requested slice is serialised into the response.
      const matches = applyAcl(await searchDiskIndex(groupId, searchQuery, viewerUsername));
      matchedCount = matches.length;
      pageItems = limit > 0 ? matches.slice(offset, offset + limit) : matches.slice(offset);
    } else if (unrestricted) {
      // The common case: SQLite hands back exactly one page.
      matchedCount = await countFolderItems(groupId, targetPath, { viewerUsername });
      pageItems = await listFolderItems(
        groupId,
        targetPath,
        limit > 0 ? { limit, offset, viewerUsername } : { offset, viewerUsername },
      );
    } else {
      // With an ACL in play the page boundaries move, so the folder is read
      // whole — one folder, not the whole group — filtered, then sliced.
      const visible = applyAcl(await listFolderItems(groupId, targetPath, { viewerUsername }));
      matchedCount = visible.length;
      pageItems = limit > 0 ? visible.slice(offset, offset + limit) : visible.slice(offset);
    }

    // Folder tiles show how much sits inside them — rolled up only for the
    // folders actually on this page, not for every folder in the group.
    const folderStats = await getFolderStats(
      groupId,
      pageItems.filter(item => item.type === 'folder').map(getItemPath),
      { viewerUsername },
    );

    // Every item carries its disk. Ids are message ids, unique per disk only, so
    // an item without one could only be opened or edited "on the default disk" —
    // which is how the drive streamed and edited the wrong file while browsing a
    // secondary one.
    const items = pageItems.map(item => {
      if (item.type !== 'folder') return { ...item, groupId };
      const folderPath = getItemPath(item);
      const stats = folderStats.get(folderPath) ?? { fileCount: 0, folderSize: 0 };
      return { ...item, groupId, fileCount: stats.fileCount, folderSize: stats.folderSize };
    });

    const filteredPaths = restrictFolders
      ? ['/']
      : (await listAllPaths(groupId, { viewerUsername })).filter(p => isPathAllowed(p, allowedPathsStr));

    const totals = await getGroupTotals(groupId, { viewerUsername });

    return NextResponse.json({
      groupId,
      items,
      totalCount: totals.totalCount,
      totalFileCount: totals.totalFileCount,
      totalSize: totals.totalSize,
      allPaths: filteredPaths,
      offset,
      limit,
      matchedCount,
      hasMore: offset + items.length < matchedCount,
    });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
