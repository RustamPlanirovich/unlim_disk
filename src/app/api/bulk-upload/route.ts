import { NextResponse, type NextRequest } from "next/server";
import { getUploadQueue } from "@/lib/upload/uploadQueue";
import { getUploadWorker } from "@/lib/upload/uploadWorker";
import { createLogger } from "@/lib/logger";
import { handleApiError } from "@/lib/api-error";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  joinValidatedPath,
  validateFilename,
  validatePath,
  ValidationError,
} from "@/lib/core/validation";
import { dataPath } from "@/lib/paths";
import { requireAdmin } from "@/lib/auth/access";

const logger = createLogger('BulkUpload');

const TEMP_DIR = dataPath('temp-uploads');

export async function POST(req: NextRequest) {
  const guard = await requireAdmin(req);
  if (!guard.ok) return guard.response;
  try {
    const formData = await req.formData();
    const uploadPath = validatePath((formData.get('path') as string) || '/');

    // Ensure temp directory exists
    if (!fs.existsSync(TEMP_DIR)) {
      fs.mkdirSync(TEMP_DIR, { recursive: true });
    }

    const files: Array<{
      filename: string;
      path: string;
      size: number;
      mimeType: string;
      tempPath: string;
    }> = [];

    const batchId = crypto.randomUUID();

    // Process all files from FormData
    for (const [key, value] of formData.entries()) {
      if (key.startsWith('file') && value instanceof File) {
        const file = value as File;
        let validatedFilename: string;
        let validatedFilePath = uploadPath;

        if (file.name.includes('/')) {
          const parts = file.name.split('/');
          const nestedFilename = parts.pop();
          if (!nestedFilename) {
            throw new ValidationError('Filename is required');
          }
          validatedFilename = validateFilename(nestedFilename);
          validatedFilePath = joinValidatedPath(uploadPath, parts.join('/'));
        } else {
          validatedFilename = validateFilename(file.name);
        }

        // Save file temporarily
        const tempFilename = `${batchId}_${crypto.randomUUID()}_${validatedFilename}`;
        const tempPath = path.join(TEMP_DIR, tempFilename);

        const buffer = Buffer.from(await file.arrayBuffer());
        fs.writeFileSync(tempPath, buffer);

        files.push({
          filename: validatedFilename,
          path: validatedFilePath,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          tempPath,
        });
      }
    }

    if (files.length === 0) {
      return NextResponse.json({ error: "No files provided" }, { status: 400 });
    }

    // Add files to queue
    const queue = getUploadQueue();
    const queueItems = files.map(f => ({
      filename: f.filename,
      path: f.path,
      size: f.size,
      mimeType: f.mimeType,
      priority: 0,
    }));

    const ids = queue.addToQueue(queueItems, batchId);

    // Store temp file paths mapping
    const mappingPath = path.join(TEMP_DIR, `${batchId}_mapping.json`);
    const mapping: Record<string, string> = {};
    ids.forEach((id, index) => {
      const file = files[index];
      if (file) {
        mapping[id] = file.tempPath;
      }
    });
    fs.writeFileSync(mappingPath, JSON.stringify(mapping, null, 2));

    // Ensure worker is running (in development mode)
    if (process.env['NODE_ENV'] !== 'production') {
      const worker = getUploadWorker();
      const status = worker.getStatus();
      if (!status.isRunning) {
        worker.start().catch(err => {
          logger.error('Failed to start worker', { message: err instanceof Error ? err.message : String(err) });
        });
      }
    }

    return NextResponse.json({
      success: true,
      batchId,
      filesAdded: files.length,
      fileIds: ids,
    });

  } catch (error) {
    if (error instanceof ValidationError) {
      return NextResponse.json({ error: (error as ValidationError).message }, { status: 400 });
    }
    return handleApiError(error, 'bulk-upload POST');
  }
}
