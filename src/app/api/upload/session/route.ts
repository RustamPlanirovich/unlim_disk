import { NextResponse } from "next/server";
import {
  type ChunkSession,
  findLatestResumableSession,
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

function hasResumeSignature(expected: {
  filename?: string;
  path?: string;
  originalSize?: number;
  totalChunks?: number;
}): expected is {
  filename: string;
  path: string;
  originalSize: number;
  totalChunks: number;
  chunkSize?: number;
} {
  return expected.filename !== undefined &&
    expected.path !== undefined &&
    expected.originalSize !== undefined &&
    expected.totalChunks !== undefined;
}

function buildSessionResponse(session: ChunkSession, compatible: boolean) {
  const uploadedChunkIndexes = Object.keys(session.chunkMessageIds).map(Number);
  const totalChunks = getSessionExpectedTotalChunks(session);
  const resumable = compatible && session.status === "uploading";
  const responseCompatible = session.status === "canceled" ? false : compatible;

  return {
    exists: true,
    uploadId: session.uploadId,
    filename: session.filename,
    path: session.path,
    totalChunks,
    receivedChunks: uploadedChunkIndexes.length,
    uploadedChunkIndexes: resumable ? uploadedChunkIndexes : [],
    status: session.status,
    compatible: responseCompatible,
  };
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const uploadId = searchParams.get("uploadId");
    const requestedFilename = searchParams.get("filename");
    const requestedPath = searchParams.get("path");
    const requestedOriginalSize = parseOptionalInteger(searchParams.get("originalSize"));
    const requestedTotalChunks = parseOptionalInteger(searchParams.get("totalChunks"));
    const requestedChunkSize = parseOptionalInteger(searchParams.get("chunkSize"));
    const expected = {
      ...(requestedFilename !== null ? { filename: validateFilename(requestedFilename) } : {}),
      ...(requestedPath !== null ? { path: validatePath(requestedPath) } : {}),
      ...(requestedOriginalSize !== undefined ? { originalSize: requestedOriginalSize } : {}),
      ...(requestedTotalChunks !== undefined ? { totalChunks: requestedTotalChunks } : {}),
      ...(requestedChunkSize !== undefined ? { chunkSize: requestedChunkSize } : {}),
    };

    if (!uploadId && !hasResumeSignature(expected)) {
      return NextResponse.json({ error: "uploadId or file resume signature required" }, { status: 400 });
    }

    let session = uploadId ? getSession(uploadId) : null;
    let compatible = session ? isSessionCompatible(session, expected) : false;

    if ((!session || !compatible) && hasResumeSignature(expected)) {
      const resumableSession = findLatestResumableSession(expected);
      if (resumableSession && resumableSession.uploadId !== session?.uploadId) {
        session = resumableSession;
        compatible = true;
      }
    }

    if (!session) {
      return NextResponse.json({ exists: false });
    }

    return NextResponse.json(buildSessionResponse(session, compatible));
  } catch (error) {
    return handleApiError(error, 'upload/session GET');
  }
}
