import type { NextRequest } from "next/server";
import { runSessionLookup } from "@/lib/upload/uploadService";
import { requireAdmin } from "@/lib/auth/access";

/** Resume discovery for the shared space. Admin-only, gated in middleware. */
export async function GET(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  return runSessionLookup(req);
}
