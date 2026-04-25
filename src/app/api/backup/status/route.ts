import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const STATE_FILE = path.join(process.cwd(), 'data', 'backup-state.json');

export async function GET() {
  if (!fs.existsSync(STATE_FILE)) {
    return NextResponse.json({ status: 'idle' });
  }
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
    return NextResponse.json(state);
  } catch {
    return NextResponse.json({ status: 'idle' });
  }
}
