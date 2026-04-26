import fs from "fs";
import os from "os";
import path from "path";
import { pipeline } from "stream/promises";
import { Readable } from "stream";

/**
 * Maximum file size accepted before we even start writing to disk.
 * Matches the Telegram Bot API limit per message (2 GB).
 * The check uses Content-Length when available; otherwise the stream
 * itself is capped while piping — see streamToTempFile().
 */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

export interface TempFileResult {
  tmpPath: string;
  size: number;
  /** Call this to unlink the temp file. Safe to call multiple times. */
  cleanup: () => void;
}

/**
 * Streams a Web API ReadableStream (or a Node.js Readable) to a temp file
 * without ever buffering the whole payload in memory.
 *
 * Throws if the stream exceeds `maxBytes`.
 */
export async function streamToTempFile(
  readable: ReadableStream<Uint8Array> | NodeJS.ReadableStream,
  maxBytes = MAX_UPLOAD_BYTES
): Promise<TempFileResult> {
  const tmpPath = path.join(os.tmpdir(), `upload-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);

  let written = 0;
  const writeStream = fs.createWriteStream(tmpPath);

  // Convert Web ReadableStream → Node Readable when needed
  const nodeReadable: NodeJS.ReadableStream =
    readable instanceof ReadableStream
      ? Readable.fromWeb(readable as Parameters<typeof Readable.fromWeb>[0])
      : readable;

  // Wrap the source so we can enforce the size limit incrementally
  async function* limitedSource(source: NodeJS.ReadableStream) {
    for await (const chunk of source) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as unknown as Uint8Array);
      written += buf.byteLength;
      if (written > maxBytes) {
        throw new Error(
          `Upload rejected: file exceeds the ${Math.round(maxBytes / 1024 / 1024)} MB limit`
        );
      }
      yield buf;
    }
  }

  try {
    await pipeline(Readable.from(limitedSource(nodeReadable)), writeStream);
  } catch (err) {
    // Best-effort cleanup on error
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }

  const cleanup = (() => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      try { fs.unlinkSync(tmpPath); } catch {}
    };
  })();

  return { tmpPath, size: written, cleanup };
}
