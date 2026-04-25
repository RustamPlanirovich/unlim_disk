import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const STATE_FILE = path.join(process.cwd(), 'data', 'backup-state.json');

export async function POST() {
  if (!fs.existsSync(STATE_FILE)) {
    return NextResponse.json({ error: 'No backup in progress' }, { status: 400 });
  }
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
    if (state.status !== 'running') {
      return NextResponse.json({ error: 'Backup is not running' }, { status: 400 });
    }
    state.status = 'paused';
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, STATE_FILE);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
