import { NextRequest, NextResponse } from "next/server";
import { startDownloadJob } from "@/lib/download/downloadJobs";
import { handleApiError } from "@/lib/api-error";
import { checkItemAccess } from "@/lib/auth/access";
import { resolveGroupId } from "@/lib/groups/storage";

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const itemId = Number(body?.itemId);
    const groupId = resolveGroupId(body?.groupId);
    if (groupId === null) {
      return NextResponse.json({ error: "Unknown groupId" }, { status: 400 });
    }

    if (!Number.isInteger(itemId)) {
      return NextResponse.json({ error: "itemId required" }, { status: 400 });
    }

    const access = await checkItemAccess(req, groupId, itemId, { byAnyId: true });
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }

    // Awaited: the job is created asynchronously, and the unawaited promise
    // serialised as `{}` — the client got no id and polled `id=undefined`.
    // The resolved item's id, so a chunk id from the client still finds its file.
    const job = await startDownloadJob({ itemId: access.item.id, groupId });
    return NextResponse.json({ job });
  } catch (error) {
    return handleApiError(error, 'download/start POST');
  }
}
