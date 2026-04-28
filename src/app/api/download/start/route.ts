import { NextResponse } from "next/server";
import { startDownloadJob } from "@/lib/download/downloadJobs";
import { handleApiError } from "@/lib/api-error";

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const itemId = Number(body?.itemId);
    const groupId = typeof body?.groupId === 'string' ? body.groupId : undefined;

    if (!Number.isInteger(itemId)) {
      return NextResponse.json({ error: "itemId required" }, { status: 400 });
    }

    const job = startDownloadJob({ itemId, groupId });
    return NextResponse.json({ job });
  } catch (error) {
    return handleApiError(error, 'download/start POST');
  }
}
