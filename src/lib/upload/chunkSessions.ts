import { getStateDb } from '../state/db';

export interface ChunkSession {
  uploadId: string;
  filename: string;
  path: string;
  mimeType: string;
  originalSize: number;
  totalChunks: number;
  chunkMessageIds: Record<number, number>;
  status: 'uploading' | 'completed' | 'failed';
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
    chunkMessageIds,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getSession(uploadId: string): ChunkSession | null {
  const database = getStateDb();
  const row = database.prepare(`
    SELECT upload_id, filename, path, mime_type, original_size, total_chunks, status, created_at, updated_at
    FROM chunk_sessions
    WHERE upload_id = ?
  `).get(uploadId) as ChunkSessionRow | undefined;

  if (!row) return null;

  const messageRows = database.prepare(`
    SELECT chunk_index, message_id
    FROM chunk_session_messages
    WHERE upload_id = ?
    ORDER BY chunk_index ASC
  `).all(uploadId) as Array<{ chunk_index: number; message_id: number }>;

  return buildChunkSession(row, messageRows);
}

export function upsertSession(session: ChunkSession): void {
  const database = getStateDb();
  const upsertSessionStatement = database.prepare(`
    INSERT OR REPLACE INTO chunk_sessions (
      upload_id, filename, path, mime_type, original_size, total_chunks, status, created_at, updated_at
    ) VALUES (
      @uploadId, @filename, @path, @mimeType, @originalSize, @totalChunks, @status, @createdAt, @updatedAt
    )
  `);
  const deleteMessagesStatement = database.prepare('DELETE FROM chunk_session_messages WHERE upload_id = ?');
  const insertMessageStatement = database.prepare(`
    INSERT INTO chunk_session_messages (upload_id, chunk_index, message_id)
    VALUES (?, ?, ?)
  `);

  const transaction = database.transaction((nextSession: ChunkSession) => {
    const updatedAt = Date.now();
    upsertSessionStatement.run({
      ...nextSession,
      updatedAt,
    });
    deleteMessagesStatement.run(nextSession.uploadId);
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

export function getCompletedChunkIds(session: ChunkSession): number[] | null {
  const ids: number[] = [];
  for (let i = 0; i < session.totalChunks; i++) {
    const msgId = session.chunkMessageIds[i];
    if (msgId === undefined) return null;
    ids.push(msgId);
  }
  return ids;
}

export function pruneOldSessions(): void {
  const database = getStateDb();
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  database.prepare(`
    DELETE FROM chunk_sessions
    WHERE status IN ('completed', 'failed') AND updated_at < ?
  `).run(cutoff);
}
