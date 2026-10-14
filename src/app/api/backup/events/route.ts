import { NextResponse, type NextRequest } from 'next/server';
import { randomUUID } from 'crypto';
import { validatePath, ValidationError } from '@/lib/core/validation';
import { insertBackupEvent } from '@/lib/backup/eventsDb';
import { requireAdmin } from '@/lib/auth/access';

function toOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json();
    const groupId = toOptionalString(body.groupId);
    const eventType = toOptionalString(body.eventType);

    if (!groupId || !eventType) {
      return NextResponse.json({ error: 'groupId and eventType are required' }, { status: 400 });
    }

    const path = body.path !== undefined ? validatePath(String(body.path)) : undefined;
    const filename = toOptionalString(body.filename);
    const id = toOptionalString(body.id) || randomUUID();
    const messageId = typeof body.messageId === 'number' ? body.messageId : undefined;
    const timestamp = typeof body.timestamp === 'number' ? body.timestamp : Date.now();

    const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? body.payload as Record<string, unknown>
      : {};

    const event = {
      id,
      groupId,
      eventType,
      timestamp,
      payload,
      ...(messageId !== undefined ? { messageId } : {}),
      ...(filename !== undefined ? { filename } : {}),
      ...(path !== undefined ? { path } : {}),
    };

    insertBackupEvent(event);

    return NextResponse.json({ ok: true, id });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
