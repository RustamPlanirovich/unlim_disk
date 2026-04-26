import { NextResponse } from 'next/server';
import { loadDiskIndex, rebuildDiskIndex, saveDiskIndex } from '@/lib/diskIndex/storage';
import { getActiveGroupId } from '@/lib/groups/storage';
import { createLogger } from '@/lib/logger';

const logger = createLogger('disk-index');

export async function GET() {
  try {
    const groupId = getActiveGroupId();
    const index = await loadDiskIndex(groupId);
    return NextResponse.json(index);
  } catch (error: any) {
    logger.error('GET error', { message: error.message });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    if (searchParams.get('action') === 'rebuild') {
      const groupId = getActiveGroupId();
      const index = await rebuildDiskIndex(groupId);
      return NextResponse.json({ success: true, buckets: Object.keys(index.items).length });
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error: any) {
    logger.error('POST error', { message: error.message });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// Update metadata for one or more items in the index (no Telegram round-trip)
export async function PATCH(req: Request) {
  try {
    const { ids, ...fields } = await req.json() as { ids: number[]; [key: string]: any };
    if (!ids || ids.length === 0) {
      return NextResponse.json({ error: 'ids required' }, { status: 400 });
    }

    const ALLOWED = ['filename', 'author', 'year', 'description', 'coverUrl', 'category', 'path'];
    const update: Record<string, any> = {};
    for (const key of ALLOWED) {
      if (key in fields) update[key] = fields[key];
    }

    const groupId = getActiveGroupId();
    const index = await loadDiskIndex(groupId);
    const idSet = new Set(ids);

    for (const bucket of Object.keys(index.items)) {
      for (const item of index.items[bucket]) {
        if (item.type !== 'file') continue;
        if (!idSet.has(item.id) && !(item.isChunked && item.chunkIds?.some(cid => idSet.has(cid)))) continue;

        if (update.path && update.path !== item.path) {
          index.items[bucket] = index.items[bucket].filter(i => i.id !== item.id);
          item.path = update.path;
          if (!index.items[update.path]) index.items[update.path] = [];
          index.items[update.path].push(item);
        }

        Object.assign(item, update);
      }
    }

    await saveDiskIndex(index, groupId);
    return NextResponse.json({ success: true });
  } catch (error: any) {
    logger.error('PATCH error', { message: error.message });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
