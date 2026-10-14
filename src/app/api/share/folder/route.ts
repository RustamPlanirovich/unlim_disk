import { NextResponse, type NextRequest } from "next/server";
import { createShareToken } from "@/lib/shareTokens/storage";
import { canUseGroup, defaultGroupIdFor, requireProfile } from "@/lib/auth/access";
import { isPathWithinGrant } from "@/lib/auth/userDb";
import { isPersonalPath, ownerFromPath } from "@/lib/userspace/paths";
import { validatePath, ValidationError } from "@/lib/core/validation";

const TTL_OPTIONS: Record<string, number> = {
  "1h":  1 * 60 * 60 * 1000,
  "1d":  1 * 24 * 60 * 60 * 1000,
  "2d":  2 * 24 * 60 * 60 * 1000,
  "7d":  7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};
const DEFAULT_TTL_MS = 1 * 24 * 60 * 60 * 1000;

export async function POST(req: NextRequest) {
  try {
    const { folderPath, groupId: bodyGroupId, ttl } = await req.json();

    if (!folderPath || typeof folderPath !== "string") {
      return NextResponse.json({ error: "Missing folderPath" }, { status: 400 });
    }

    const guard = await requireProfile(req);
    if (!guard.ok) return guard.response;
    const profile = guard.profile;
    const isAdmin = profile.role === 'admin';
    const username = profile.username;

    if (!isAdmin && !profile.canShare) {
      return NextResponse.json({ error: "Sharing is disabled for your account" }, { status: 403 });
    }

    const validatedFolderPath = validatePath(folderPath);

    // A folder token names a path rather than an item, so the ownership rule has
    // to be read off the path here.
    //
    // Two things are being prevented. A public link aimed into someone else's
    // personal space, or at the personal root itself — which `isPathAllowed`
    // would have waved through for any account with a blank `allowed_paths`.
    // And, in the other direction, the shared-space path ACL being applied to a
    // user's own folder, which would stop them sharing what is theirs.
    const isOwnPersonal = !isAdmin && ownerFromPath(validatedFolderPath) === username;

    if (isPersonalPath(validatedFolderPath) && !isAdmin && !isOwnPersonal) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // `restrict_folders` describes the shared drive — it is how an admin hides
    // shared folders from an account. Applying it to the account's own personal
    // folder would leave them unable to share what is theirs, so both it and the
    // path ACL are skipped there.
    //
    // A folder link publishes the files in it as well, so an account that is not
    // shown files may not publish a folder either. And the path has to lie inside
    // the grant: `isPathAllowed` also passes every ancestor of it, `/` included,
    // which let an account granted `/Books/Fiction` publish the whole drive.
    if (!isAdmin && !isOwnPersonal) {
      if (profile.restrictFolders || profile.restrictFiles) {
        return NextResponse.json({ error: "Access to folders is restricted" }, { status: 403 });
      }
      if (!isPathWithinGrant(validatedFolderPath, profile.allowedPaths)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const ttlMs = TTL_OPTIONS[ttl] ?? DEFAULT_TTL_MS;
    const groupId = bodyGroupId || defaultGroupIdFor(profile);

    if (!groupId) {
      return NextResponse.json({ error: "Missing groupId" }, { status: 500 });
    }

    // The disk id comes out of the request body, and the path ACL above says
    // nothing about which disk that path is on: without this a user could mint a
    // public link to a folder on a disk they were never granted.
    if (!canUseGroup(profile, groupId)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const shareToken = createShareToken(validatedFolderPath, groupId, ttlMs, username);
    return NextResponse.json({ token: shareToken.token, expiresAt: shareToken.expiresAt });
  } catch (e) {
    if (e instanceof ValidationError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
