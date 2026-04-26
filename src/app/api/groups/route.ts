import { NextResponse } from 'next/server';
import { loadGroups, saveGroups } from '@/lib/groups/storage';
import type { GroupsConfig } from '@/lib/groups/types';
import { handleApiError } from '@/lib/api-error';

export async function GET() {
  return NextResponse.json(loadGroups());
}

export async function POST(req: Request) {
  try {
    const body: GroupsConfig = await req.json();
    if (!Array.isArray(body.groups)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }
    const activeCount = body.groups.filter(g => g.role === 'active').length;
    if (activeCount !== 1) {
      return NextResponse.json({ error: 'Exactly one group must be active' }, { status: 400 });
    }
    saveGroups(body);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return handleApiError(e, 'groups POST');
  }
}
