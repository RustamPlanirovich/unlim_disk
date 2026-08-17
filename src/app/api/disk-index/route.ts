import { NextResponse } from 'next/server';
import { invalidateDiskIndexCache, loadDiskIndex, rebuildDiskIndex, queueIndexBackup } from '@/lib/diskIndex/storage';
import { updateFileMetadata } from '@/lib/diskIndex/db';
import { getActiveGroupId } from '@/lib/groups/storage';
import { handleApiError } from '@/lib/api-error';
import { createLogger } from '@/lib/logger';
import { syncBookSearchIndex, syncBookSearchIndexForIds } from '@/lib/books/indexer';
import { getRebuildStatus } from '@/lib/diskIndex/rebuildStatus';

const logger = createLogger('disk-index');

function backupDiskDbInBackground(groupId: string): void {
  queueIndexBackup(groupId);
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    if (searchParams.get('action') === 'status') {
      const status = getRebuildStatus();
      return NextResponse.json(status || { rebuilding: false });
    }
    const groupId = getActiveGroupId();
    const index = await loadDiskIndex(groupId);
    return NextResponse.json(index);
  } catch (error) {
    return handleApiError(error, 'disk-index GET');
  }
}

export async function POST(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    if (searchParams.get('action') === 'rebuild') {
      const groupId = getActiveGroupId();
      const full = searchParams.get('full') === 'true';
      const index = await rebuildDiskIndex(groupId, full);
      syncBookSearchIndex(groupId);
      return NextResponse.json({ success: true, buckets: Object.keys(index.items).length });
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return handleApiError(error, 'disk-index POST');
  }
}

// Update metadata for one or more items in the index (no Telegram round-trip)
export async function PATCH(req: Request) {
  try {
    const { ids, ...fields } = await req.json() as { ids: number[]; [key: string]: any };
    if (!ids || ids.length === 0) {
      return NextResponse.json({ error: 'ids required' }, { status: 400 });
    }

    const ALLOWED = ['filename', 'author', 'year', 'description', 'coverUrl', 'category', 'path', 'tags', 'isBroken'];
    const update: Record<string, any> = {};
    for (const key of ALLOWED) {
      if (key in fields) update[key] = fields[key];
    }

    const groupId = getActiveGroupId();
    updateFileMetadata(groupId, ids, update);
    syncBookSearchIndexForIds(groupId, ids);
    invalidateDiskIndexCache(groupId);
    const index = await loadDiskIndex(groupId);
    const idSet = new Set(ids);

    for (const bucket of Object.keys(index.items)) {
      const bucketItems = index.items[bucket];
      if (!bucketItems) continue;

      for (const item of bucketItems) {
        if (item.type !== 'file') continue;
        if (!idSet.has(item.id) && !(item.isChunked && item.chunkIds?.some(cid => idSet.has(cid)))) continue;

        if (update['path'] && update['path'] !== item.path) {
          const targetPath = update['path'];
          index.items[bucket] = bucketItems.filter(i => i.id !== item.id);
          item.path = targetPath;
          if (!index.items[targetPath]) index.items[targetPath] = [];
          const targetBucket = index.items[targetPath];
          if (targetBucket) {
            targetBucket.push(item);
          }
        }

        Object.assign(item, update);
      }
    }

    backupDiskDbInBackground(groupId);
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error, 'disk-index PATCH');
  }
}
