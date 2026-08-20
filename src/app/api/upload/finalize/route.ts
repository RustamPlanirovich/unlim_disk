import { runFinalize } from "@/lib/upload/uploadService";

/** The shared-space chunked finalize. Admin-only, gated in middleware. */
export async function POST(req: Request) {
  return runFinalize(req);
}
