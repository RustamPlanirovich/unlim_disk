import fs from 'fs';
import path from 'path';
import { getDataDir } from '@/lib/paths';

const DATA_DIR = getDataDir();

export interface SavedBookRecommendation {
  id: string;
  groupId: string;
  topic: string;
  title?: string;
  pitch?: string;
  answer?: string;
  mustHaveRationale?: string;
  bookIds: number[];
  reasons: string[];
  books: SavedRecommendedBook[];
  learningPath: string[];
  practiceTasks: string[];
  selfCheck: string[];
  studyPlan?: SavedStudyPlan;
  retrievalDiagnostics?: SavedRetrievalDiagnostics;
  createdAt: number;
  updatedAt: number;
  sourceBookCount: number;
  /** Username of the author; absent on collections made before ownership existed. */
  createdBy?: string;
  /** `private` collections are visible to their author and to admins only. Absent means shared. */
  visibility?: 'shared' | 'private';
  /** How many books were asked for; kept so a refresh reproduces the same size. */
  requestedBookCount?: number;
}

export interface SavedRecommendedBook {
  bookId: number;
  priority: number;
  section?: string;
  why?: string;
  useFor?: string;
  checkYourself?: string;
  keyQuestions: string[];
  userAdded?: boolean;
  aiStatus?: 'pending' | 'approved' | 'rejected';
  aiReason?: string;
}

export interface SavedStudyPlan {
  title?: string;
  duration?: string;
  phases: SavedStudyPlanPhase[];
  rules: string[];
  checkpoints: string[];
}

export interface SavedStudyPlanPhase {
  title: string;
  duration?: string;
  bookIds: number[];
  goal?: string;
  tasks: string[];
  selfCheck: string[];
}

export interface SavedRetrievalDiagnostics {
  topic: string;
  totalBookCount: number;
  retrievedCandidateCount: number;
  shortlistedBookCount: number;
  semanticEnabled: boolean;
  generatedAt: number;
  topCandidates: SavedRetrievalCandidate[];
}

export interface SavedRetrievalCandidate {
  bookId: number;
  filename: string;
  searchScore: number;
  matchReason: string[];
}

function sanitizeGroupId(groupId: string): string {
  return groupId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function storageFile(groupId: string): string {
  return path.join(DATA_DIR, `book-recommendations-${sanitizeGroupId(groupId)}.json`);
}

function normalizeRecommendation(groupId: string, value: Partial<SavedBookRecommendation>): SavedBookRecommendation {
  const now = Date.now();
  const bookIds = Array.isArray(value.bookIds) ? value.bookIds.map(Number).filter(Number.isFinite) : [];
  const books = normalizeBooks(value.books, bookIds);
  const normalized: SavedBookRecommendation = {
    id: typeof value.id === 'string' && value.id ? value.id : `${now}-${Math.random().toString(36).slice(2, 8)}`,
    groupId,
    topic: typeof value.topic === 'string' ? value.topic : '',
    bookIds: books.length ? books.map(book => book.bookId) : bookIds,
    reasons: Array.isArray(value.reasons) ? value.reasons.filter((reason): reason is string => typeof reason === 'string') : [],
    books,
    learningPath: normalizeStringArray(value.learningPath, 12),
    practiceTasks: normalizeStringArray(value.practiceTasks, 12),
    selfCheck: normalizeStringArray(value.selfCheck, 12),
    createdAt: Number(value.createdAt) || now,
    updatedAt: Number(value.updatedAt) || now,
    sourceBookCount: Number(value.sourceBookCount) || 0,
  };
  if (typeof value.title === 'string') normalized.title = value.title;
  if (typeof value.createdBy === 'string' && value.createdBy) normalized.createdBy = value.createdBy;
  if (value.visibility === 'private' || value.visibility === 'shared') normalized.visibility = value.visibility;
  const requestedBookCount = Math.floor(Number(value.requestedBookCount));
  if (Number.isFinite(requestedBookCount) && requestedBookCount > 0) normalized.requestedBookCount = requestedBookCount;
  if (typeof value.pitch === 'string') normalized.pitch = value.pitch;
  if (typeof value.answer === 'string') normalized.answer = value.answer;
  if (typeof value.mustHaveRationale === 'string') normalized.mustHaveRationale = value.mustHaveRationale;
  const retrievalDiagnostics = normalizeRetrievalDiagnostics(value.retrievalDiagnostics);
  if (retrievalDiagnostics) normalized.retrievalDiagnostics = retrievalDiagnostics;
  const studyPlan = normalizeStudyPlan(value.studyPlan);
  if (studyPlan) normalized.studyPlan = studyPlan;
  return normalized;
}

function normalizeStringArray(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text) result.push(text);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeBooks(value: unknown, fallbackBookIds: number[]): SavedRecommendedBook[] {
  const source = Array.isArray(value) ? value : fallbackBookIds.map((bookId, index) => ({ bookId, priority: index + 1 }));
  const seen = new Set<number>();
  const result: SavedRecommendedBook[] = [];

  for (const item of source) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<SavedRecommendedBook>;
    const bookId = Number(raw.bookId);
    if (!Number.isFinite(bookId) || seen.has(bookId)) continue;
    seen.add(bookId);
    const normalized: SavedRecommendedBook = {
      bookId,
      priority: Number(raw.priority) || result.length + 1,
      keyQuestions: normalizeStringArray(raw.keyQuestions, 6),
    };
    if (typeof raw.section === 'string') normalized.section = raw.section;
    if (typeof raw.why === 'string') normalized.why = raw.why;
    if (typeof raw.useFor === 'string') normalized.useFor = raw.useFor;
    if (typeof raw.checkYourself === 'string') normalized.checkYourself = raw.checkYourself;
    if (raw.userAdded === true) normalized.userAdded = true;
    if (raw.aiStatus === 'pending' || raw.aiStatus === 'approved' || raw.aiStatus === 'rejected') {
      normalized.aiStatus = raw.aiStatus;
    }
    if (typeof raw.aiReason === 'string') normalized.aiReason = raw.aiReason;
    result.push(normalized);
  }

  return result.sort((a, b) => a.priority - b.priority);
}

function normalizeStudyPlan(value: unknown): SavedStudyPlan | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<SavedStudyPlan>;
  const phases = Array.isArray(raw.phases)
    ? raw.phases.map(normalizeStudyPlanPhase).filter((phase): phase is SavedStudyPlanPhase => Boolean(phase)).slice(0, 10)
    : [];
  if (!phases.length && !normalizeStringArray(raw.rules, 10).length && !normalizeStringArray(raw.checkpoints, 10).length) return undefined;
  const plan: SavedStudyPlan = {
    phases,
    rules: normalizeStringArray(raw.rules, 10),
    checkpoints: normalizeStringArray(raw.checkpoints, 10),
  };
  if (typeof raw.title === 'string') plan.title = raw.title;
  if (typeof raw.duration === 'string') plan.duration = raw.duration;
  return plan;
}

function normalizeStudyPlanPhase(value: unknown): SavedStudyPlanPhase | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<SavedStudyPlanPhase>;
  if (typeof raw.title !== 'string' || !raw.title.trim()) return undefined;
  const phase: SavedStudyPlanPhase = {
    title: raw.title.trim(),
    bookIds: Array.isArray(raw.bookIds) ? raw.bookIds.map(Number).filter(Number.isFinite) : [],
    tasks: normalizeStringArray(raw.tasks, 10),
    selfCheck: normalizeStringArray(raw.selfCheck, 10),
  };
  if (typeof raw.duration === 'string') phase.duration = raw.duration;
  if (typeof raw.goal === 'string') phase.goal = raw.goal;
  return phase;
}

function normalizeRetrievalDiagnostics(value: unknown): SavedRetrievalDiagnostics | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<SavedRetrievalDiagnostics>;
  const topCandidates = Array.isArray(raw.topCandidates)
    ? raw.topCandidates.map(normalizeRetrievalCandidate).filter((candidate): candidate is SavedRetrievalCandidate => Boolean(candidate)).slice(0, 20)
    : [];
  const topic = typeof raw.topic === 'string' ? raw.topic.trim().slice(0, 500) : '';
  if (!topic && topCandidates.length === 0) return undefined;
  return {
    topic,
    totalBookCount: Math.max(0, Math.floor(Number(raw.totalBookCount) || 0)),
    retrievedCandidateCount: Math.max(0, Math.floor(Number(raw.retrievedCandidateCount) || 0)),
    shortlistedBookCount: Math.max(0, Math.floor(Number(raw.shortlistedBookCount) || 0)),
    semanticEnabled: raw.semanticEnabled === true,
    generatedAt: Number(raw.generatedAt) || Date.now(),
    topCandidates,
  };
}

function normalizeRetrievalCandidate(value: unknown): SavedRetrievalCandidate | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<SavedRetrievalCandidate>;
  const bookId = Number(raw.bookId);
  if (!Number.isFinite(bookId)) return undefined;
  return {
    bookId,
    filename: typeof raw.filename === 'string' ? raw.filename.trim().slice(0, 500) : '',
    searchScore: Math.max(0, Number(raw.searchScore) || 0),
    matchReason: normalizeStringArray(raw.matchReason, 8),
  };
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

/** Removes one stored collection; used when a generation produced nothing usable. */
export function deleteBookRecommendation(groupId: string, id: string): void {
  const items = loadBookRecommendations(groupId);
  const next = items.filter(item => item.id !== id);
  if (next.length === items.length) return;

  const file = storageFile(groupId);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}
