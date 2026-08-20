import type { NextRequest } from "next/server";
import { runUpload } from "@/lib/upload/uploadService";
import { resolvePersonalScope } from "@/lib/userspace/guard";

/**
 * The personal upload.
 *
 * Every value the engine could be steered by is taken from the resolved scope
 * rather than from the request: the owner, the group, and the path the upload is
 * confined to. The request may still choose a folder, but only inside that path.
 */
export async function POST(req: NextRequest) {
  const resolved = await resolvePersonalScope(req);
  if (!resolved.ok) return resolved.response;

  const { scope } = resolved;
  return runUpload(req, {
    owner: scope.owner,
    groupId: scope.groupId,
    confineToPath: scope.homePath,
  });
}
