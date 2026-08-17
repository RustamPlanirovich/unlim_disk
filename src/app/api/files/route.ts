import { NextResponse, type NextRequest } from "next/server";
import { loadDiskIndex } from "@/lib/diskIndex/storage";
import { getActiveGroupId } from "@/lib/groups/storage";
import { validatePath, validateSearchQuery, ValidationError } from "@/lib/core/validation";
import type { DiskIndexItem } from "@/lib/diskIndex/types";
import { matchesDiskIndexSearch } from "@/lib/search/search";

function computeFolderStats(items: DiskIndexItem[]) {
  const folderStats = new Map<string, { fileCount: number; folderSize: number }>();
  const folders = items.filter(item => item.type === 'folder');
  const folderPaths = new Set<string>(['/']);

  for (const folder of folders) {
    const full = folder.path === '/' ? `/${folder.name}` : `${folder.path}/${folder.name}`;
    folderPaths.add(full);
  }

  for (const item of items) {
    if (item.type !== 'file') continue;
    for (const folderPath of folderPaths) {
      if (folderPath === '/') {
        const root = folderStats.get('/') ?? { fileCount: 0, folderSize: 0 };
        root.fileCount++;
        root.folderSize += item.size || 0;
        folderStats.set('/', root);
        continue;
      }
      if (item.path === folderPath || item.path.startsWith(folderPath + '/')) {
        const stats = folderStats.get(folderPath) ?? { fileCount: 0, folderSize: 0 };
        stats.fileCount++;
        stats.folderSize += item.size || 0;
        folderStats.set(folderPath, stats);
      }
    }
  }

  return folderStats;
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
        restrictFiles = user.restrict_files === 1;
        restrictFolders = user.restrict_folders === 1;
      } else {
        allowedPathsStr = '';
      }
    }

    const { isPathAllowed } = await import("@/lib/auth/userDb");
    if (!isPathAllowed(targetPath, allowedPathsStr)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const groupId = searchParams.get('groupId') || getActiveGroupId();
    const index = await loadDiskIndex(groupId);
    const allItems: DiskIndexItem[] = Object.values(index.items).flat();

    const activeItems = searchQuery
      ? allItems.filter(item => matchesDiskIndexSearch(item, searchQuery))
      : (index.items[targetPath] ?? []);

    const folderStats = computeFolderStats(allItems);
    const enrichedItems = activeItems.map(item => {
      if (item.type !== 'folder') return item;
      const folderPath = item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
      const stats = folderStats.get(folderPath) ?? { fileCount: 0, folderSize: 0 };
      return { ...item, fileCount: stats.fileCount, folderSize: stats.folderSize };
    });

    const getItemPath = (item: DiskIndexItem) => {
      if (item.type === 'folder') {
        return item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
      } else {
        return item.path === '/' ? `/${item.filename}` : `${item.path}/${item.filename}`;
      }
    };

    let filteredItems = enrichedItems.filter(item => isPathAllowed(getItemPath(item), allowedPathsStr));

    if (restrictFiles) {
      filteredItems = filteredItems.filter(item => item.type !== 'file');
    }

    if (restrictFolders) {
      filteredItems = filteredItems.filter(item => item.type !== 'folder');
    }

    const allPaths = [...new Set([
      ...Object.keys(index.items),
      ...allItems
        .filter(item => item.type === 'folder')
        .map(item => item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`),
      '/',
    ])];

    const filteredPaths = restrictFolders
      ? ['/']
      : allPaths.filter(p => isPathAllowed(p, allowedPathsStr));

    const fileItems = allItems.filter(item => item.type === 'file');
    const totalSize = fileItems.reduce((sum, item) => sum + (item.size || 0), 0);
    const totalCount = allItems.length;
    const totalFileCount = fileItems.length;

    return NextResponse.json({ items: filteredItems, totalCount, totalFileCount, totalSize, allPaths: filteredPaths });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
