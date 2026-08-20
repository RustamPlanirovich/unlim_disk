import type { NextRequest } from "next/server";
import { runSessionLookup } from "@/lib/upload/uploadService";
import { resolvePersonalScope } from "@/lib/userspace/guard";

/**
 * Resume discovery for a personal upload.
 *
 * The confinement is what scopes it: sessions are looked up by filename, path
 * and size, so without it two users uploading an identically named file of the
 * same size could be handed each other's progress.
 */
export async function GET(req: NextRequest) {
  const resolved = await resolvePersonalScope(req);
  if (!resolved.ok) return resolved.response;

  return runSessionLookup(req, {
    owner: resolved.scope.owner,
    groupId: resolved.scope.groupId,
    confineToPath: resolved.scope.homePath,
  });
}
