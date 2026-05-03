import fs from 'fs';
import path from 'path';

const DATA_DIR = path.join(process.cwd(), 'data');

export interface SavedBookRecommendation {
  id: string;
  groupId: string;
  topic: string;
  title?: string;
  pitch?: string;
  bookIds: number[];
  reasons: string[];
  createdAt: number;
  updatedAt: number;
  sourceBookCount: number;
}

function sanitizeGroupId(groupId: string): string {
  return groupId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function storageFile(groupId: string): string {
  return path.join(DATA_DIR, `book-recommendations-${sanitizeGroupId(groupId)}.json`);
}

function normalizeRecommendation(groupId: string, value: Partial<SavedBookRecommendation>): SavedBookRecommendation {
  const now = Date.now();
  const normalized: SavedBookRecommendation = {
    id: typeof value.id === 'string' && value.id ? value.id : `${now}-${Math.random().toString(36).slice(2, 8)}`,
    groupId,
    topic: typeof value.topic === 'string' ? value.topic : '',
    bookIds: Array.isArray(value.bookIds) ? value.bookIds.map(Number).filter(Number.isFinite) : [],
    reasons: Array.isArray(value.reasons) ? value.reasons.filter((reason): reason is string => typeof reason === 'string') : [],
    createdAt: Number(value.createdAt) || now,
    updatedAt: Number(value.updatedAt) || now,
    sourceBookCount: Number(value.sourceBookCount) || 0,
  };
  if (typeof value.title === 'string') normalized.title = value.title;
  if (typeof value.pitch === 'string') normalized.pitch = value.pitch;
  return normalized;
}

export function loadBookRecommendations(groupId: string): SavedBookRecommendation[] {
  try {
    const file = storageFile(groupId);
    if (!fs.existsSync(file)) return [];
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .map(item => normalizeRecommendation(groupId, item as Partial<SavedBookRecommendation>))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function saveBookRecommendation(groupId: string, recommendation: SavedBookRecommendation): SavedBookRecommendation {
  const items = loadBookRecommendations(groupId);
  const normalized = normalizeRecommendation(groupId, recommendation);
  const next = [normalized, ...items.filter(item => item.id !== normalized.id)];

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = storageFile(groupId);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
  return normalized;
}
