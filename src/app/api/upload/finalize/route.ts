import type { NextRequest } from "next/server";
import { runFinalize } from "@/lib/upload/uploadService";
import { requireAdmin } from "@/lib/auth/access";

/** The shared-space chunked finalize. Admin-only, gated in middleware. */
export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  return runFinalize(req);
}
