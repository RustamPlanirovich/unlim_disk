import { NextResponse, type NextRequest } from 'next/server';
import { startBackup } from '@/lib/backup/start';
import { handleApiError } from '@/lib/api-error';
import { requireAdmin } from '@/lib/auth/access';

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const body = await req.json();
    const { sourceGroupId, targetGroupIds } = body as { sourceGroupId: string; targetGroupIds: string[] };

    if (!sourceGroupId || !targetGroupIds?.length) {
      return NextResponse.json({ error: 'sourceGroupId and targetGroupIds required' }, { status: 400 });
    }
    if (targetGroupIds.includes(sourceGroupId)) {
      return NextResponse.json({ error: 'Source and target must be different groups' }, { status: 400 });
    }

    const result = startBackup(sourceGroupId, targetGroupIds);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 409 });
    return NextResponse.json(result.resumed ? { ok: true, resumed: true } : { ok: true });
  } catch (e) {
    return handleApiError(e, 'backup/start POST');
  }
}
