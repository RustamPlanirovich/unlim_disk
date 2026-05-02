import { NextResponse } from "next/server";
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

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetPath = validatePath(searchParams.get('path') || '/');
    const searchQuery = validateSearchQuery(searchParams.get('search') || '');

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

    const allPaths = [...new Set([
      ...Object.keys(index.items),
      ...allItems
        .filter(item => item.type === 'folder')
        .map(item => item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`),
      '/',
    ])];

    const fileItems = allItems.filter(item => item.type === 'file');
    const totalSize = fileItems.reduce((sum, item) => sum + (item.size || 0), 0);
    const totalCount = allItems.length;
    const totalFileCount = fileItems.length;

    return NextResponse.json({ items: enrichedItems, totalCount, totalFileCount, totalSize, allPaths });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
