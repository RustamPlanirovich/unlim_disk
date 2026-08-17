import { NextRequest, NextResponse } from "next/server";
import { startDownloadJob } from "@/lib/download/downloadJobs";
import { handleApiError } from "@/lib/api-error";
import { checkItemAccess } from "@/lib/auth/access";
import { getActiveGroupId } from "@/lib/groups/storage";

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const itemId = Number(body?.itemId);
    const groupId = typeof body?.groupId === 'string' ? body.groupId : undefined;

    if (!Number.isInteger(itemId)) {
      return NextResponse.json({ error: "itemId required" }, { status: 400 });
    }

    const access = await checkItemAccess(req, groupId || getActiveGroupId(), itemId, { byAnyId: true });
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }

    const job = startDownloadJob({ itemId, groupId });
    return NextResponse.json({ job });
  } catch (error) {
    return handleApiError(error, 'download/start POST');
  }
}
