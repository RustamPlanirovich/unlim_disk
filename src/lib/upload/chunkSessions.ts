import { getStateDb } from '../state/db';

export interface ChunkSession {
  uploadId: string;
  filename: string;
  path: string;
  mimeType: string;
  originalSize: number;
  totalChunks: number;
  chunkSize?: number;
  /**
   * Identifies the version of the file being uploaded (the client sends its
   * `lastModified`). Name, path and size alone do not: an edited document of the
   * same size matched an earlier unfinished upload, and the client skipped the
   * "already uploaded" chunks — stitching the new file from the old one's parts.
   */
  fingerprint?: string;
  chunkMessageIds: Record<number, number>;
  status: 'uploading' | 'completed' | 'failed' | 'canceled';
  createdAt: number;
  updatedAt: number;
}

type ChunkSessionRow = {
  upload_id: string;
  filename: string;
  path: string;
  mime_type: string;
  original_size: number;
  total_chunks: number;
  chunk_size: number | null;
  fingerprint: string | null;
  status: ChunkSession['status'];
  created_at: number;
  updated_at: number;
};

function buildChunkSession(row: ChunkSessionRow, messageRows: Array<{ chunk_index: number; message_id: number }>): ChunkSession {
  const chunkMessageIds: Record<number, number> = {};
  for (const messageRow of messageRows) {
    chunkMessageIds[messageRow.chunk_index] = messageRow.message_id;
  }

  return {
    uploadId: row.upload_id,
    filename: row.filename,
    path: row.path,
    mimeType: row.mime_type,
    originalSize: row.original_size,
    totalChunks: row.total_chunks,
    ...(row.chunk_size !== null ? { chunkSize: row.chunk_size } : {}),
    ...(row.fingerprint !== null ? { fingerprint: row.fingerprint } : {}),
    chunkMessageIds,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getChunkMessageRows(uploadId: string): Array<{ chunk_index: number; message_id: number }> {
  const database = getStateDb();
  return database.prepare(`
    SELECT chunk_index, message_id
    FROM chunk_session_messages
    WHERE upload_id = ?
    ORDER BY chunk_index ASC
  `).all(uploadId) as Array<{ chunk_index: number; message_id: number }>;
}

function getObservedTotalChunks(messageRows: Array<{ chunk_index: number }>): number {
  if (messageRows.length === 0) return 0;
  return Math.max(...messageRows.map(row => row.chunk_index)) + 1;
}

export function getSession(uploadId: string): ChunkSession | null {
  const database = getStateDb();
  const row = database.prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, fingerprint, status, created_at, updated_at
    FROM chunk_sessions
    WHERE upload_id = ?
  `).get(uploadId) as ChunkSessionRow | undefined;

  if (!row) return null;

  const messageRows = getChunkMessageRows(uploadId);

  return buildChunkSession(row, messageRows);
}

export function upsertSession(session: ChunkSession): void {
  const database = getStateDb();
  const upsertSessionStatement = database.prepare(`
    INSERT INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, fingerprint, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @chunkSize, @fingerprint, @status, @createdAt, @updatedAt
    )
    ON CONFLICT(upload_id) DO UPDATE SET
      filename = excluded.filename,
      path = excluded.path,
      mime_type = excluded.mime_type,
      original_size = excluded.original_size,
      total_chunks = excluded.total_chunks,
      chunk_size = excluded.chunk_size,
      fingerprint = COALESCE(excluded.fingerprint, chunk_sessions.fingerprint),
      status = excluded.status,
      updated_at = excluded.updated_at
  `);
  const insertMessageStatement = database.prepare(`
    INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);

  const transaction = database.transaction((nextSession: ChunkSession) => {
    const updatedAt = Date.now();
    upsertSessionStatement.run({
      ...nextSession,
      chunkSize: nextSession.chunkSize ?? null,
      fingerprint: nextSession.fingerprint ?? null,
      updatedAt,
    });
    for (const [chunkIndex, messageId] of Object.entries(nextSession.chunkMessageIds)) {
      insertMessageStatement.run(nextSession.uploadId, Number(chunkIndex), messageId);
    }
  });

  transaction(session);
}

export function recordChunk(uploadId: string, chunkIndex: number, messageId: number): ChunkSession | null {
  const database = getStateDb();
  const transaction = database.transaction((nextUploadId: string, nextChunkIndex: number, nextMessageId: number) => {
    const exists = database.prepare('SELECT 1 FROM chunk_sessions WHERE upload_id = ?').get(nextUploadId);
    if (!exists) return null;

    database.prepare(`
      INSERT OR REPLACE INTO chunk_session_messages (upload_id, chunk_index, message_id)
      VALUES (?, ?, ?)
    `).run(nextUploadId, nextChunkIndex, nextMessageId);
    database.prepare('UPDATE chunk_sessions SET updated_at = ? WHERE upload_id = ?').run(Date.now(), nextUploadId);
    return getSession(nextUploadId);
  });

  return transaction(uploadId, chunkIndex, messageId);
}

export function updateSessionTotalChunks(uploadId: string, totalChunks: number): void {
  const database = getStateDb();
  database.prepare(`
    UPDATE chunk_sessions
    SET total_chunks = ?, updated_at = ?
    WHERE upload_id = ?
  `).run(totalChunks, Date.now(), uploadId);
}

export function markSessionCompleted(uploadId: string): void {
  const database = getStateDb();
  database.prepare(`
    UPDATE chunk_sessions
    SET status = 'completed', updated_at = ?
    WHERE upload_id = ?
  `).run(Date.now(), uploadId);
}

export function markSessionFailed(uploadId: string): void {
  const database = getStateDb();
  database.prepare(`
    UPDATE chunk_sessions
    SET status = 'failed', updated_at = ?
    WHERE upload_id = ?
  `).run(Date.now(), uploadId);
}

export function markSessionCanceled(uploadId: string): void {
  const database = getStateDb();
  database.prepare(`
    UPDATE chunk_sessions
    SET status = 'canceled', updated_at = ?
    WHERE upload_id = ?
  `).run(Date.now(), uploadId);
}

export function deleteSession(uploadId: string): void {
  const database = getStateDb();
  const transaction = database.transaction((nextUploadId: string) => {
    database.prepare('DELETE FROM chunk_session_messages WHERE upload_id = ?').run(nextUploadId);
    database.prepare('DELETE FROM chunk_sessions WHERE upload_id = ?').run(nextUploadId);
  });

  transaction(uploadId);
}

export function getCompletedChunkIds(session: ChunkSession): number[] | null {
  const messageRows = getChunkMessageRows(session.uploadId);
  const expectedTotalChunks = Math.max(session.totalChunks, getObservedTotalChunks(messageRows));
  const chunkMessageIds: Record<number, number> = {};
  for (const row of messageRows) {
    chunkMessageIds[row.chunk_index] = row.message_id;
  }

  const ids: number[] = [];
  for (let i = 0; i < expectedTotalChunks; i++) {
    const msgId = chunkMessageIds[i];
    if (msgId === undefined) return null;
    ids.push(msgId);
  }
  return ids;
}

export function getSessionExpectedTotalChunks(session: ChunkSession): number {
  const messageRows = getChunkMessageRows(session.uploadId);
  return Math.max(session.totalChunks, getObservedTotalChunks(messageRows));
}

export function isSessionCompatible(
  session: ChunkSession,
  expected: {
    filename?: string;
    path?: string;
    originalSize?: number;
    totalChunks?: number;
    chunkSize?: number;
    fingerprint?: string;
  },
): boolean {
  if (expected.filename !== undefined && session.filename !== expected.filename) return false;
  // A session from before fingerprints existed has none and is not judged on it.
  if (
    expected.fingerprint !== undefined &&
    session.fingerprint !== undefined &&
    session.fingerprint !== expected.fingerprint
  ) {
    return false;
  }
  if (expected.path !== undefined && session.path !== expected.path) return false;
  if (expected.originalSize !== undefined && session.originalSize !== expected.originalSize) return false;
  if (
    expected.chunkSize !== undefined &&
    session.chunkSize !== undefined &&
    session.chunkSize !== expected.chunkSize
  ) {
    return false;
  }
  if (expected.totalChunks !== undefined) {
    const observedTotalChunks = getSessionExpectedTotalChunks(session);
    if (observedTotalChunks !== expected.totalChunks) return false;
  }
  return true;
}

export function getAllSessionChunkIds(uploadId: string): number[] {
  const rows = getChunkMessageRows(uploadId);
  return rows.map(row => row.message_id);
}

export function findLatestCompletedSessionChunkIds(filename: string, path: string, originalSize: number): number[] | null {
  const database = getStateDb();
  const row = database.prepare(`
    SELECT upload_id
    FROM chunk_sessions
    WHERE filename = ? AND path = ? AND original_size = ? AND status = 'completed'
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(filename, path, originalSize) as { upload_id: string } | undefined;

  if (!row) return null;
  const ids = getAllSessionChunkIds(row.upload_id);
  return ids.length > 0 ? ids : null;
}

export function findLatestResumableSession(expected: {
  filename: string;
  path: string;
  originalSize: number;
  totalChunks: number;
  chunkSize?: number;
  fingerprint?: string;
}): ChunkSession | null {
  // Found by description alone — the caller holds no upload id that proves the
  // session is theirs — so the file version has to match exactly; a session
  // without a fingerprint cannot show that it does.
  if (expected.fingerprint === undefined) return null;
  const database = getStateDb();
  const rows = database.prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, chunk_size, fingerprint, status, created_at, updated_at
    FROM chunk_sessions
    WHERE filename = ?
      AND path = ?
      AND original_size = ?
      AND status = 'uploading'
    ORDER BY updated_at DESC
    LIMIT 10
  `).all(expected.filename, expected.path, expected.originalSize) as ChunkSessionRow[];

  for (const row of rows) {
    const session = buildChunkSession(row, getChunkMessageRows(row.upload_id));
    if (session.fingerprint === expected.fingerprint && isSessionCompatible(session, expected)) {
      return session;
    }
  }

  return null;
}

export function pruneOldSessions(): void {
  const database = getStateDb();
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  database.prepare(`
    DELETE FROM chunk_sessions
    WHERE status IN ('completed', 'failed', 'canceled') AND updated_at < ?
  `).run(cutoff);
}
