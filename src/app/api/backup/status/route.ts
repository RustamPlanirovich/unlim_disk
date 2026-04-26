import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { logBackupEvent } from '@/lib/backupLogger';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import { randomUUID } from 'crypto';

const STATE_FILE = path.join(process.cwd(), 'data', 'backup-state.json');

export async function GET() {
  if (!fs.existsSync(STATE_FILE)) {
    return NextResponse.json({ status: 'idle' });
  }
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
    const payload = { status: state.status };
    logBackupEvent('info', 'backup_status_checked', payload);
    insertBackupEvent({
      id: randomUUID(),
      groupId: state.sourceGroupId || 'backup',
      eventType: 'backup_status_checked',
      timestamp: Date.now(),
      payload,
    });
    return NextResponse.json(state);
  } catch {
    return NextResponse.json({ status: 'idle' });
  }
}
