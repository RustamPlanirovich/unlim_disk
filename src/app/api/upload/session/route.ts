import { NextResponse } from "next/server";
import {
  getSession,
  getSessionExpectedTotalChunks,
  isSessionCompatible,
} from "@/lib/upload/chunkSessions";
import { handleApiError } from "@/lib/api-error";
import { validateFilename, validatePath, ValidationError } from "@/lib/core/validation";

function parseOptionalInteger(value: string | null): number | undefined {
  if (value === null || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ValidationError("Invalid numeric session parameter");
  }
  return parsed;
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const uploadId = searchParams.get("uploadId");
    if (!uploadId) {
      return NextResponse.json({ error: "uploadId required" }, { status: 400 });
    }

    const session = getSession(uploadId);
    if (!session) {
      return NextResponse.json({ exists: false });
    }

    const uploadedChunkIndexes = Object.keys(session.chunkMessageIds).map(Number);
    const requestedFilename = searchParams.get("filename");
    const requestedPath = searchParams.get("path");
    const requestedOriginalSize = parseOptionalInteger(searchParams.get("originalSize"));
    const requestedTotalChunks = parseOptionalInteger(searchParams.get("totalChunks"));
    const expected = {
      ...(requestedFilename !== null ? { filename: validateFilename(requestedFilename) } : {}),
      ...(requestedPath !== null ? { path: validatePath(requestedPath) } : {}),
      ...(requestedOriginalSize !== undefined ? { originalSize: requestedOriginalSize } : {}),
      ...(requestedTotalChunks !== undefined ? { totalChunks: requestedTotalChunks } : {}),
    };
    const compatible = isSessionCompatible(session, expected);
    const totalChunks = getSessionExpectedTotalChunks(session);

    return NextResponse.json({
      exists: true,
      uploadId: session.uploadId,
      filename: session.filename,
      path: session.path,
      totalChunks,
      receivedChunks: uploadedChunkIndexes.length,
      uploadedChunkIndexes: compatible ? uploadedChunkIndexes : [],
      status: session.status,
      compatible,
    });
  } catch (error) {
    return handleApiError(error, 'upload/session GET');
  }
}
