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
import { defaultGroupIdForGrant } from "@/lib/auth/access";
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

    // Read the cookie off the request rather than via next/headers: the
    // standalone build loses the request AsyncLocalStorage scope inside route
    // handlers, so `cookies()` throws "called outside a request scope".
    const session = req.cookies.get('ud_session')?.value;
    const { getSessionData } = await import("@/lib/auth/session");
    const sessionData = await getSessionData(session);

    let allowedPathsStr = '/';
    let allowedGroupsStr = '';
    let restrictFiles = false;
    let restrictFolders = false;
    const { hasLocalConfiguredTelegramSession } = await import("@/lib/auth/session");
    const hasLocal = hasLocalConfiguredTelegramSession(req.url);

    if (!hasLocal && sessionData?.role === 'user') {
      const { getUserByUsername } = await import("@/lib/auth/userDb");
      const user = getUserByUsername(sessionData.username);
      if (user) {
        // This endpoint backs the drive tab; without that section the user has
        // no business listing folders here, whatever their path ACL says.
        const { isSectionAllowed } = await import("@/lib/auth/sections");
        if (!isSectionAllowed('drive', user.allowed_sections)) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        allowedPathsStr = user.allowed_paths;
        allowedGroupsStr = user.allowed_groups;
        restrictFiles = user.restrict_files === 1;
        restrictFolders = user.restrict_folders === 1;
      } else {
        allowedPathsStr = '';
        allowedGroupsStr = '-';
      }
    }

    // Who this listing is for, decided once and passed to every query below.
    // `undefined` means an unrestricted read: the admin, and the local bypass.
    // Anyone else sees the shared space only — their own files are served by
    // the personal section, not by the shared drive.
    const viewerUsername = !hasLocal && sessionData?.role === 'user' ? sessionData.username : undefined;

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

    const items = pageItems.map(item => {
      if (item.type !== 'folder') return item;
      const folderPath = getItemPath(item);
      const stats = folderStats.get(folderPath) ?? { fileCount: 0, folderSize: 0 };
      return { ...item, fileCount: stats.fileCount, folderSize: stats.folderSize };
    });

    const filteredPaths = restrictFolders
      ? ['/']
      : (await listAllPaths(groupId, { viewerUsername })).filter(p => isPathAllowed(p, allowedPathsStr));

    const totals = await getGroupTotals(groupId, { viewerUsername });

    return NextResponse.json({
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
