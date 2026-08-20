import { NextResponse, type NextRequest } from 'next/server';
import { resolvePersonalScope } from '@/lib/userspace/guard';
import { getQuotaSnapshot } from '@/lib/userspace/quota';
import { handleApiError } from '@/lib/api-error';

/** What the caller holds and what is left, for the quota bar. */
export async function GET(req: NextRequest) {
  try {
    const resolved = await resolvePersonalScope(req);
    if (!resolved.ok) return resolved.response;

    const snapshot = await getQuotaSnapshot(resolved.scope.owner);
    // The group id is deliberately not returned: it is a Telegram chat id, of no
    // use to the client and not something a user needs to know about.
    return NextResponse.json({
      limitBytes: snapshot.limitBytes,
      usedBytes: snapshot.usedBytes,
      trashBytes: snapshot.trashBytes,
      reservedBytes: snapshot.reservedBytes,
      availableBytes: snapshot.availableBytes,
      homePath: resolved.scope.homePath,
    });
  } catch (error) {
    return handleApiError(error, 'my/quota GET');
  }
}
