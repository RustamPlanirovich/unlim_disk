import { NextResponse, type NextRequest } from "next/server";
import { validateFolderName, validatePath, ValidationError } from "@/lib/core/validation";
import { createFolder, folderExistsMessage } from "@/lib/drive/createFolder";
import { resolveGroupId } from "@/lib/groups/storage";
import { notifyUploadCreated } from "@/lib/telegram/botNotifications";
import { requireAdmin } from "@/lib/auth/access";

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const { name, path = '/', groupId: requestedGroupId } = await req.json();
    // The disk being browsed. A new folder may still default to the active
    // disk — it touches no existing id — but the drive now always names one:
    // without it a folder made while viewing disk B appeared on disk A.
    const groupId = resolveGroupId(requestedGroupId);
    if (groupId === null) {
      return NextResponse.json({ error: "Unknown groupId" }, { status: 400 });
    }

    if (!name) {
      return NextResponse.json({ error: "Missing required params" }, { status: 400 });
    }

    const validatedName = validateFolderName(name);
    const validatedPath = validatePath(path);
    const created = await createFolder(groupId, validatedName, validatedPath);
    if (!created.ok) {
      return NextResponse.json(
        { error: folderExistsMessage(validatedName), code: 'FOLDER_EXISTS' },
        { status: 409 },
      );
    }
    notifyUploadCreated(validatedName, validatedPath, 'folder-create').catch(() => {});

    return NextResponse.json({ success: true, folder: { name: validatedName, path: validatedPath } });
  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
