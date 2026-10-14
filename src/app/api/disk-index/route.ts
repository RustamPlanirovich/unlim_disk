import { NextResponse, type NextRequest } from 'next/server';
import { browsableDisksFor, canAccessItem, canUseSection, defaultGroupIdFor, getAccessProfile, isAdminRequest } from '@/lib/auth/access';
import { ensureDiskIndexReady, invalidateDiskIndexCache, loadDiskIndex, rebuildDiskIndex, queueIndexBackup } from '@/lib/diskIndex/storage';
import { countGroupFiles, listGroupFiles, updateFileMetadata } from '@/lib/diskIndex/db';
import { getActiveGroupId, loadGroups, requireNamedGroupId } from '@/lib/groups/storage';
import { handleApiError } from '@/lib/api-error';
import { createLogger } from '@/lib/logger';
import { syncBookSearchIndex, syncBookSearchIndexForIds } from '@/lib/books/indexer';
import { getRebuildCheckpoint, getRebuildStatus } from '@/lib/diskIndex/rebuildStatus';

const logger = createLogger('disk-index');

function backupDiskDbInBackground(groupId: string): void {
  queueIndexBackup(groupId);
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    if (searchParams.get('action') === 'status') {
      const status = getRebuildStatus();
      if (status) return NextResponse.json(status);
      // A rebuild that died half way leaves a partial index and holds back the
      // group's snapshot uploads until it is resumed; say so.
      const checkpoint = getRebuildCheckpoint();
      return NextResponse.json(checkpoint
        ? { rebuilding: false, interrupted: true, groupId: checkpoint.groupId }
        : { rebuilding: false });
    }

    const profile = await getAccessProfile(req);
    if (!profile) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    // Feeds both the library and the drive, so either section unlocks it.
    if (!canUseSection(profile, 'books', 'drive')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // The index can be read for any disk the caller may browse, not just the
    // active one: with several disks granted, a screen pinned to the active one
    // shows the wrong library.
    const requestedGroupId = searchParams.get('groupId');
    if (requestedGroupId && !browsableDisksFor(profile).some(disk => disk.id === requestedGroupId)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    // Not the active disk unconditionally: a user granted only a secondary disk
    // would read the active one's index through this fallback.
    const groupId = requestedGroupId || defaultGroupIdFor(profile);
    if (!groupId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Paged mode: hand back a slice of the group's files so a caller can paint
    // its first screen without waiting for the whole index — forty thousand
    // items is tens of megabytes of JSON. Opt-in, so callers that still want
    // the full index keep the old response shape.
    if (searchParams.get('paged') === '1') {
      await ensureDiskIndexReady(groupId);

      const limitParam = Number(searchParams.get('limit') ?? 200);
      const offsetParam = Number(searchParams.get('offset') ?? 0);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), 1000) : 200;
      const offset = Number.isFinite(offsetParam) && offsetParam > 0 ? Math.floor(offsetParam) : 0;

      const total = await countGroupFiles(groupId);
      const page = await listGroupFiles(groupId, { limit, offset });
      const visible = profile.role === 'admin' ? page : page.filter(item => canAccessItem(profile, item));
      const items = visible.map(item => ({ ...item, groupId }));

      return NextResponse.json({ groupId, items, offset, limit, total, hasMore: offset + page.length < total });
    }

    const index = await loadDiskIndex(groupId);

    // The whole index used to go out verbatim. That was invisible while the
    // library was admin-only, but a plain user reaches this now, so their path
    // ACL has to be applied here too — not just in /api/files.
    // The full index is tens of megabytes, so its disk is named once rather
    // than on every row; a caller that opens an item from it stamps it on.
    if (profile.role === 'admin') {
      return NextResponse.json({ ...index, groupId });
    }

    const items: typeof index.items = {};
    for (const [path, bucket] of Object.entries(index.items)) {
      const visible = bucket.filter(item => canAccessItem(profile, item));
      if (visible.length > 0) items[path] = visible;
    }

    return NextResponse.json({ ...index, groupId, items });
  } catch (error) {
    return handleApiError(error, 'disk-index GET');
  }
}

export async function POST(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    if (searchParams.get('action') === 'rebuild') {
      // A rebuild wipes the group's rows and re-reads them from Telegram, and
      // it can now be pointed at any group. Both are admin territory — the
      // middleware only checks that the caller is signed in.
      const profile = await getAccessProfile(req);
      if (!profile) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
      }
      if (profile.role !== 'admin') {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }

      // Without an explicit group only the active one can be rebuilt, which
      // left no way to re-read a backup group — the very group whose index is
      // most likely to have drifted from what Telegram actually holds.
      const requestedGroupId = searchParams.get('groupId');
      let groupId = getActiveGroupId();
      if (requestedGroupId) {
        const known = loadGroups().groups.some(group => group.id === requestedGroupId);
        if (!known) {
          return NextResponse.json({ error: 'Unknown groupId' }, { status: 400 });
        }
        groupId = requestedGroupId;
      }

      const full = searchParams.get('full') === 'true';
      const index = await rebuildDiskIndex(groupId, full);
      await syncBookSearchIndex(groupId);
      return NextResponse.json({ success: true, groupId, buckets: Object.keys(index.items).length });
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    return handleApiError(error, 'disk-index POST');
  }
}

// Update metadata for one or more items in the index (no Telegram round-trip)
export async function PATCH(req: NextRequest) {
  try {
    // Editing the catalogue is an admin chore; a reader with the books section
    // can browse and download, but not rewrite what everyone else sees.
    if (!await isAdminRequest(req)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { ids, groupId: requestedGroupId, ...fields } = await req.json() as {
      ids: number[]; groupId?: string; [key: string]: any;
    };
    if (!ids || ids.length === 0) {
      return NextResponse.json({ error: 'ids required' }, { status: 400 });
    }
    // See /api/metadata: the disk is part of what identifies these items.
    const groupId = requireNamedGroupId(requestedGroupId);
    if (groupId === null) {
      return NextResponse.json({ error: 'groupId is required' }, { status: 400 });
    }

    const ALLOWED = ['filename', 'author', 'year', 'description', 'coverUrl', 'category', 'path', 'tags', 'isBroken'];
    const update: Record<string, any> = {};
    for (const key of ALLOWED) {
      if (key in fields) update[key] = fields[key];
    }

    await updateFileMetadata(groupId, ids, update);
    await syncBookSearchIndexForIds(groupId, ids);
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
