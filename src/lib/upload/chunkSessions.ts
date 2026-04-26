import fs from 'fs';
import path from 'path';

const DATA_DIR = path.join(process.cwd(), 'data');
const SESSIONS_FILE = path.join(DATA_DIR, 'chunk-sessions.json');

export interface ChunkSession {
  uploadId: string;
  filename: string;
  path: string;
  mimeType: string;
  originalSize: number;
  totalChunks: number;
  // chunkIndex -> telegram message id
  chunkMessageIds: Record<number, number>;
  status: 'uploading' | 'completed' | 'failed';
  createdAt: number;
  updatedAt: number;
}

function readSessions(): Record<string, ChunkSession> {
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf-8'));
    }
  } catch {}
  return {};
}

function writeSessions(sessions: Record<string, ChunkSession>): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = SESSIONS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(sessions, null, 2), 'utf-8');
  fs.renameSync(tmp, SESSIONS_FILE);
}

export function getSession(uploadId: string): ChunkSession | null {
  return readSessions()[uploadId] ?? null;
}

export function upsertSession(session: ChunkSession): void {
  const sessions = readSessions();
  sessions[session.uploadId] = { ...session, updatedAt: Date.now() };
  writeSessions(sessions);
}

export function recordChunk(uploadId: string, chunkIndex: number, messageId: number): ChunkSession | null {
  const sessions = readSessions();
  const session = sessions[uploadId];
  if (!session) return null;
  session.chunkMessageIds[chunkIndex] = messageId;
  session.updatedAt = Date.now();
  writeSessions(sessions);
  return session;
}

export function markSessionCompleted(uploadId: string): void {
  const sessions = readSessions();
  if (sessions[uploadId]) {
    sessions[uploadId].status = 'completed';
    sessions[uploadId].updatedAt = Date.now();
    writeSessions(sessions);
  }
}

export function markSessionFailed(uploadId: string): void {
  const sessions = readSessions();
  if (sessions[uploadId]) {
    sessions[uploadId].status = 'failed';
    sessions[uploadId].updatedAt = Date.now();
    writeSessions(sessions);
  }
}

// Returns sorted chunk message IDs if all chunks are present, otherwise null
export function getCompletedChunkIds(session: ChunkSession): number[] | null {
  const ids: number[] = [];
  for (let i = 0; i < session.totalChunks; i++) {
    const msgId = session.chunkMessageIds[i];
    if (msgId === undefined) return null;
    ids.push(msgId);
  }
  return ids;
}

// Prune sessions older than 7 days that are completed or failed
export function pruneOldSessions(): void {
  const sessions = readSessions();
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let changed = false;
  for (const [id, s] of Object.entries(sessions)) {
    if ((s.status === 'completed' || s.status === 'failed') && s.updatedAt < cutoff) {
      delete sessions[id];
      changed = true;
    }
  }
  if (changed) writeSessions(sessions);
}
