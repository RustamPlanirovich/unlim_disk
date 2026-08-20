import { runUpload } from "@/lib/upload/uploadService";

/**
 * The shared-space upload. Admin-only, gated in middleware.
 *
 * An empty scope is what the engine treats as "no owner, no confinement, group
 * chosen by the request" — exactly what this route did before the engine moved
 * out of it to be shared with `/api/my/upload`.
 */
export async function POST(req: Request) {
  return runUpload(req);
}
