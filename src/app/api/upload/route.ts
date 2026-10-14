import type { NextRequest } from "next/server";
import { runUpload } from "@/lib/upload/uploadService";
import { requireAdmin } from "@/lib/auth/access";

/**
 * The shared-space upload. Admin-only, gated in middleware.
 *
 * An empty scope is what the engine treats as "no owner, no confinement, group
 * chosen by the request" — exactly what this route did before the engine moved
 * out of it to be shared with `/api/my/upload`.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  return runUpload(req);
}
