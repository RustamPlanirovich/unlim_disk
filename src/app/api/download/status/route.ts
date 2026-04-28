import { NextResponse } from "next/server";
import { getDownloadJob } from "@/lib/download/downloadJobs";
import { handleApiError } from "@/lib/api-error";

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "id required" }, { status: 400 });
    }

    const job = getDownloadJob(id);
    if (!job) {
      return NextResponse.json({ error: "Download job not found" }, { status: 404 });
    }

    return NextResponse.json({ job });
  } catch (error) {
    return handleApiError(error, 'download/status GET');
  }
}
