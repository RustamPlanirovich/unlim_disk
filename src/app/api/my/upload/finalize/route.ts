import type { NextRequest } from "next/server";
import { runFinalize } from "@/lib/upload/uploadService";
import { resolvePersonalScope } from "@/lib/userspace/guard";

export async function POST(req: NextRequest) {
  const resolved = await resolvePersonalScope(req);
  if (!resolved.ok) return resolved.response;

  const { scope } = resolved;
  return runFinalize(req, {
    owner: scope.owner,
    groupId: scope.groupId,
    confineToPath: scope.homePath,
  });
}
