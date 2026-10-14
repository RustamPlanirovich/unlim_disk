import { NextResponse, type NextRequest } from 'next/server';
import fs from 'fs';
import path from 'path';
import { getTelegramClient } from '@/lib/telegram/client';
import { resetGroupIndex } from '@/lib/diskIndex/db';
import { invalidateDiskIndexCache } from '@/lib/diskIndex/storage';
import { loadGroups } from '@/lib/groups/storage';
import { handleApiError } from '@/lib/api-error';
import { getDataDir } from '@/lib/paths';
import { requireAdmin } from '@/lib/auth/access';

const DATA_DIR = getDataDir();

function sanitizeGroupId(groupId: string): string {
  return groupId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const groupId = decodeURIComponent(id);

  const groups = loadGroups();
  const group = groups.groups.find(g => g.id === groupId);
  if (!group) {
    return NextResponse.json({ error: 'Group not found' }, { status: 404 });
  }

  try {
    // 1. Delete all messages in the Telegram group
    const client = await getTelegramClient();
    let deletedMessages = 0;
    try {
      const entity = await client.getEntity(groupId);
      const messages = await client.getMessages(entity, { limit: 1000 });
      const ids = (messages as any[]).map((m: any) => m.id);
      if (ids.length > 0) {
        await client.deleteMessages(entity, ids, { revoke: true });
        deletedMessages = ids.length;
      }
    } catch (e: any) {
      // non-fatal: continue with local cleanup
    }

    // 2. Clear DB records for this group
    await resetGroupIndex(groupId);

    // 3. Clear backup events for this group
    try {
      const backupDb = (await import('@/lib/backup/eventsDb')).getBackupEventsDbPath();
      const Database = (await import('better-sqlite3')).default;
      const bdb = new Database(backupDb);
      bdb.prepare('DELETE FROM backup_events WHERE group_id = ?').run(groupId);
      bdb.close();
    } catch {}

    // 4. Remove meta file
    const metaFile = path.join(DATA_DIR, `disk-index-meta-${sanitizeGroupId(groupId)}.json`);
    if (fs.existsSync(metaFile)) fs.unlinkSync(metaFile);

    // 5. Reset backup-state.json if it references this group
    const backupStateFile = path.join(DATA_DIR, 'backup-state.json');
    if (fs.existsSync(backupStateFile)) {
      try {
        const state = JSON.parse(fs.readFileSync(backupStateFile, 'utf-8'));
        if (state.sourceGroupId === groupId || (state.targetGroupIds ?? []).includes(groupId)) {
          fs.unlinkSync(backupStateFile);
        }
      } catch {}
    }

    // 6. Invalidate in-memory cache
    invalidateDiskIndexCache(groupId);

    return NextResponse.json({ ok: true, deletedMessages });
  } catch (e) {
    return handleApiError(e, 'groups/reset POST');
  }
}
