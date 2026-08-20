import { runSessionLookup } from "@/lib/upload/uploadService";

/** Resume discovery for the shared space. Admin-only, gated in middleware. */
export async function GET(req: Request) {
  return runSessionLookup(req);
}
