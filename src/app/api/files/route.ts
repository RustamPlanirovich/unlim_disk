import { NextResponse } from "next/server";
import { loadDiskIndex } from "@/lib/diskIndex/storage";
import { getActiveGroupId } from "@/lib/groups/storage";
import { validatePath, validateSearchQuery, ValidationError } from "@/lib/core/validation";
import type { DiskIndexItem } from "@/lib/diskIndex/types";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetPath = validatePath(searchParams.get('path') || '/');
    const searchQuery = validateSearchQuery(searchParams.get('search') || '').toLowerCase();

    const groupId = searchParams.get('groupId') || getActiveGroupId();
    const index = await loadDiskIndex(groupId);

    const allItems: DiskIndexItem[] = Object.values(index.items).flat();

    let activeItems: DiskIndexItem[];

    if (searchQuery) {
      activeItems = allItems.filter(item => {
        if (item.type === 'folder') {
          return item.name.toLowerCase().includes(searchQuery);
        }
        const matchesTitle = item.filename?.toLowerCase().includes(searchQuery);
        const matchesDescription = item.description?.toLowerCase().includes(searchQuery);
        const matchesAuthor = item.author?.toLowerCase().includes(searchQuery);
        const matchesYear = item.year?.toString().toLowerCase().includes(searchQuery);
        const formatSize = (bytes: number) => {
          if (bytes === 0) return '0 B';
          const k = 1024;
          const sizes = ['B', 'KB', 'MB', 'GB'];
          const i = Math.floor(Math.log(bytes) / Math.log(k));
          return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
        };
        const matchesSize = item.size ? formatSize(item.size).toLowerCase().includes(searchQuery) : false;
        return matchesTitle || matchesDescription || matchesAuthor || matchesYear || matchesSize;
      });
    } else {
      activeItems = index.items[targetPath] ?? [];
    }

    // allPaths from index keys + explicit folder full paths
    const pathSet = new Set<string>(Object.keys(index.items));
    allItems.forEach(item => {
      if (item.type === 'folder') {
        const full = item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
        pathSet.add(full);
      }
    });
    if (!pathSet.has('/')) pathSet.add('/');
    const allPaths = [...pathSet];

    // Compute per-folder stats (recursive: count all files and sum sizes under each folder path)
    const folderStats = new Map<string, { fileCount: number; folderSize: number }>();
    for (const [dirPath, dirItems] of Object.entries(index.items)) {
      for (const item of dirItems) {
        if (item.type !== 'file') continue;
        // credit this file to every ancestor folder key in the index
        for (const [fp] of Object.entries(index.items)) {
          if (fp === '/') continue;
          if (dirPath === fp || dirPath.startsWith(fp + '/')) {
            const s = folderStats.get(fp) ?? { fileCount: 0, folderSize: 0 };
            s.fileCount++;
            s.folderSize += (item as any).size || 0;
            folderStats.set(fp, s);
          }
        }
        // also credit to root
        const root = folderStats.get('/') ?? { fileCount: 0, folderSize: 0 };
        root.fileCount++;
        root.folderSize += (item as any).size || 0;
        folderStats.set('/', root);
      }
    }

    // Attach stats to folder items
    const enrichedItems = activeItems.map(item => {
      if (item.type !== 'folder') return item;
      const folderPath = item.path === '/' ? `/${item.name}` : `${item.path}/${item.name}`;
      const stats = folderStats.get(folderPath) ?? { fileCount: 0, folderSize: 0 };
      return { ...item, fileCount: stats.fileCount, folderSize: stats.folderSize };
    });

    const totalSize = allItems
      .filter(item => item.type === 'file')
      .reduce((sum, item) => sum + ((item as any).size || 0), 0);

    const totalCount = allItems.length;

    return NextResponse.json({ items: enrichedItems, totalCount, totalSize, allPaths });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Error fetching files:", error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
