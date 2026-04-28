import { NextResponse } from "next/server";
import { controlDownloadJob } from "@/lib/download/downloadJobs";
import { handleApiError } from "@/lib/api-error";

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ACTIONS = new Set(['pause', 'resume', 'cancel']);

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const id = typeof body?.id === 'string' ? body.id : '';
    const action = typeof body?.action === 'string' ? body.action : '';

    if (!id || !ACTIONS.has(action)) {
      return NextResponse.json({ error: "id and valid action required" }, { status: 400 });
    }

    const job = controlDownloadJob(id, action as 'pause' | 'resume' | 'cancel');
    return NextResponse.json({ job });
  } catch (error) {
    return handleApiError(error, 'download/control POST');
  }
}
