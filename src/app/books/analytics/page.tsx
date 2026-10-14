"use client";

import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Database,
  Download,
  FilePlus2,
  FileText,
  FolderTree,
  Image as ImageIcon,
  Folder,
  HardDrive,
  Layers,
  ListChecks,
  Menu,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import Sidebar from "@/components/Sidebar";
import BookReaderModal from "@/components/books/BookReaderModal";
import PromptSettingsModal from "@/components/books/PromptSettingsModal";
import type { BookItem } from "@/lib/books/types";
import {
  DEFAULT_COLLECTION_BOOK_COUNT,
  MAX_COLLECTION_BOOK_COUNT,
  MIN_COLLECTION_BOOK_COUNT,
  normalizeCollectionBookCount,
} from "@/lib/books/collectionLimits";
import { BOOK_EXTENSIONS, BOOK_MIME_TYPES } from "@/lib/books/types";
import { formatSize } from "@/lib/files/formatters";
import styles from "./page.module.css";

interface SavedRecommendedBook {
  bookId: number;
  priority: number;
  section?: string;
  why?: string;
  useFor?: string;
  checkYourself?: string;
  keyQuestions: string[];
  userAdded?: boolean;
  aiStatus?: "pending" | "approved" | "rejected";
  aiReason?: string;
}

interface SavedStudyPlanPhase {
  title: string;
  duration?: string;
  bookIds: number[];
  goal?: string;
  tasks: string[];
  selfCheck: string[];
}

interface SavedStudyPlan {
  title?: string;
  duration?: string;
  phases: SavedStudyPlanPhase[];
  rules: string[];
  checkpoints: string[];
}

interface SavedBookRecommendation {
  id: string;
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
  requestedBookCount?: number;
}

interface SavedRetrievalDiagnostics {
  topic: string;
  totalBookCount: number;
  retrievedCandidateCount: number;
  shortlistedBookCount: number;
  semanticEnabled: boolean;
  generatedAt: number;
  topCandidates: SavedRetrievalCandidate[];
}

interface SavedRetrievalCandidate {
  bookId: number;
  filename: string;
  searchScore: number;
  matchReason: string[];
}

interface SearchIndexStats {
  dbSizeBytes: number;
  totalBooks: number;
  booksWithDescription: number;
  booksWithEmbeddings: number;
  booksWithExtractedText: number;
  activeEmbeddingModel: string;
  staleEmbeddingRows: number;
  pendingJobs: number;
  runningJobs: number;
  failedJobs: number;
  pendingByType: Record<string, number>;
  averageSearchLatencyMs: number | null;
  p95SearchLatencyMs: number | null;
  searchLatencySamples: number;
  lastRebuildAt: number | null;
  booksWithoutAuthor?: number;
  booksWithoutDescription?: number;
  booksWithoutTags?: number;
  editionGroupCount?: number;
  duplicateBookCount?: number;
  readBookCount?: number;
  ratedBookCount?: number;
}

interface FailedIndexJobBook {
  bookId: number;
  filename: string;
  path: string;
  size: number;
  mimeType: string;
  types: string[];
  error: string;
  permanent: boolean;
  attempts: number;
  updatedAt: number;
}

interface FailedIndexJobList {
  items: FailedIndexJobBook[];
  total: number;
}

interface SearchWeights {
  keyword: number;
  semantic: number;
  metadata: number;
  exact: number;
  content: number;
}

interface BookUserState {
  bookId: number;
  status: "unread" | "reading" | "read" | "skipped";
  rating: number | null;
  notes: string;
  readAt: number | null;
  updatedAt: number;
}

interface RecommendationRating {
  recommendationId: string;
  groupId: string;
  topic: string;
  verdict: "helpful" | "partial" | "not_helpful";
  score: number | null;
  notes: string;
  createdAt: number;
  updatedAt: number;
}

interface RecommendationRatingsSummary {
  totalRatings: number;
  helpfulCount: number;
  partialCount: number;
  notHelpfulCount: number;
  averageScore: number | null;
}

interface SearchIndexWorkerStatus {
  running: boolean;
  paused: boolean;
  processing: boolean;
  hasLease?: boolean;
  lastTickAt: number | null;
  lastProcessed: number;
  lastCompleted: number;
  lastFailed: number;
  lastError: string;
}

interface SearchEvalSetSummary {
  queryCount: number;
  evaluatedQueryCount: number;
  expectedBookCount: number;
}

interface SearchEvalRunResult {
  queryCount: number;
  evaluatedQueryCount: number;
  expectedBookCount: number;
  recallAt20: number | null;
  recallAt50: number | null;
  noMetadataTop20: number;
  durationMs: number;
}

interface SearchIndexResponse {
  stats?: SearchIndexStats | null;
  worker?: SearchIndexWorkerStatus | null;
  evalSet?: SearchEvalSetSummary | null;
  weights?: SearchWeights;
  defaultWeights?: SearchWeights;
  error?: string;
  queuedEmbeddingJobs?: number;
  queuedExtractTextJobs?: number;
  queuedMetadataJobs?: number;
  queuedCoverJobs?: number;
  queuedAiMetadataJobs?: number;
  queuedCaptionJobs?: number;
  queuedCategorizeJobs?: number;
  taxonomy?: CategoryTaxonomy | null;
  retriedJobs?: number;
}

interface CategoryTaxonomy {
  updatedAt: number;
  model: string;
  sampled: number;
  categories: Array<{ id: string; name: string; description: string }>;
}

interface SearchDiagnosticResult {
  id: number;
  filename: string;
  author: string;
  year: string;
  path: string;
  combinedScore: number;
  keywordScore: number;
  semanticScore: number;
}

interface FolderItem {
  id: number;
  type: "folder";
  name?: string;
  filename?: string;
  path: string;
  date: number;
}

type DiskItem = BookItem | FolderItem;

function isBook(item: DiskItem): item is BookItem {
  if (item.type !== "file") return false;
  if (item.mimeType && BOOK_MIME_TYPES.includes(item.mimeType)) return true;
  const ext = (item.filename || "").split(".").pop()?.toLowerCase();
  return Boolean(ext && BOOK_EXTENSIONS.includes(ext));
}

function joinPath(parent: string, name: string) {
  if (parent === "/") return `/${name}`;
  return `${parent}/${name}`;
}

function parentPath(path: string) {
  if (path === "/") return "/";
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.length ? `/${parts.join("/")}` : "/";
}

function normalizeRecommendation(raw: Partial<SavedBookRecommendation>): SavedBookRecommendation {
  const bookIds = Array.isArray(raw.bookIds) ? raw.bookIds.map(Number).filter(Number.isFinite) : [];
  const books = Array.isArray(raw.books) && raw.books.length
    ? raw.books
    : bookIds.map((bookId, index) => ({ bookId, priority: index + 1, keyQuestions: [] }));
  const normalized: SavedBookRecommendation = {
    id: raw.id || "",
    topic: raw.topic || "",
    bookIds,
    reasons: Array.isArray(raw.reasons) ? raw.reasons : [],
    books,
    learningPath: Array.isArray(raw.learningPath) ? raw.learningPath : [],
    practiceTasks: Array.isArray(raw.practiceTasks) ? raw.practiceTasks : [],
    selfCheck: Array.isArray(raw.selfCheck) ? raw.selfCheck : [],
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    sourceBookCount: Number(raw.sourceBookCount) || 0,
  };
  if (typeof raw.title === "string") normalized.title = raw.title;
  if (Number(raw.requestedBookCount) > 0) normalized.requestedBookCount = Number(raw.requestedBookCount);
  if (typeof raw.pitch === "string") normalized.pitch = raw.pitch;
  if (typeof raw.answer === "string") normalized.answer = raw.answer;
  if (typeof raw.mustHaveRationale === "string") normalized.mustHaveRationale = raw.mustHaveRationale;
  if (raw.studyPlan) normalized.studyPlan = raw.studyPlan;
  if (raw.retrievalDiagnostics) normalized.retrievalDiagnostics = raw.retrievalDiagnostics;
  return normalized;
}

/**
 * What each slider in "Веса поиска" actually multiplies in the final score
 * (see `scoreCandidate` in lib/books/searchService). Shown on hover so the
 * panel stays compact.
 */
const WEIGHT_HINTS: Record<"keyword" | "semantic" | "metadata" | "exact" | "content", string> = {
  keyword: "Совпадение слов запроса с названием, автором, тегами и описанием (полнотекстовый поиск). Основной вес: поднимайте, если ищут по словам из названия и получают мусор.",
  semantic: "Близость по смыслу через embeddings — находит книги, где нужных слов нет вовсе. Учитывается только у книг с embeddings; у остальных этот вес автоматически переливается в keyword. Поднимайте для запросов «по теме».",
  metadata: "Полнота карточки книги: есть автор, год, описание, теги, извлечённый текст. Поднимайте, чтобы вверх шли нормально заполненные книги, а не голые имена файлов.",
  exact: "Бонус за точное вхождение фразы запроса в название или автора. Поднимайте, если книги ищут по точному названию.",
  content: "Бонус книгам, у которых извлечён текст первых страниц (кнопка Extract). Небольшая добавка за «проиндексирована глубже».",
};

export default function BookAnalyticsPage() {
  const [diskItems, setDiskItems] = useState<DiskItem[]>([]);
  const [books, setBooks] = useState<BookItem[]>([]);
  const [recommendations, setRecommendations] = useState<SavedBookRecommendation[]>([]);
  const [topic, setTopic] = useState("маркетинг и переговоры");
  // How many relevant books the AI should put into the collection.
  const [bookCount, setBookCount] = useState(String(DEFAULT_COLLECTION_BOOK_COUNT));
  const [loading, setLoading] = useState(true);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [planningId, setPlanningId] = useState<string | null>(null);
  const [reviewingBookKey, setReviewingBookKey] = useState<string | null>(null);
  const [readerContext, setReaderContext] = useState<BookItem | null>(null);
  const [pickerFor, setPickerFor] = useState<SavedBookRecommendation | null>(null);
  const [selectedRecommendationId, setSelectedRecommendationId] = useState<string | null>(null);
  const [pickerPath, setPickerPath] = useState("/");
  const [pickerSearch, setPickerSearch] = useState("");
  const [indexStats, setIndexStats] = useState<SearchIndexStats | null>(null);
  const [taxonomy, setTaxonomy] = useState<CategoryTaxonomy | null>(null);
  const [taxonomyOpen, setTaxonomyOpen] = useState(false);
  const [indexBusy, setIndexBusy] = useState(false);
  const [failedJobs, setFailedJobs] = useState<FailedIndexJobList | null>(null);
  const [failedOpen, setFailedOpen] = useState(false);
  const [failedLoading, setFailedLoading] = useState(false);
  const [retryingBookId, setRetryingBookId] = useState<number | null>(null);
  const [diagnosticQuery, setDiagnosticQuery] = useState("маркетинг");
  const [diagnosticResults, setDiagnosticResults] = useState<SearchDiagnosticResult[]>([]);
  const [diagnosticLoading, setDiagnosticLoading] = useState(false);
  const [workerStatus, setWorkerStatus] = useState<SearchIndexWorkerStatus | null>(null);
  const [indexAction, setIndexAction] = useState<string | null>(null);
  const [evalSet, setEvalSet] = useState<SearchEvalSetSummary | null>(null);
  const [evalResult, setEvalResult] = useState<SearchEvalRunResult | null>(null);
  const [evalBusy, setEvalBusy] = useState(false);
  const [weights, setWeights] = useState<SearchWeights | null>(null);
  const [defaultWeights, setDefaultWeights] = useState<SearchWeights | null>(null);
  const [excludeRead, setExcludeRead] = useState(false);
  const [collapseEditions, setCollapseEditions] = useState(false);
  const [userStatesById, setUserStatesById] = useState<Record<number, BookUserState>>({});
  const [recommendationRatings, setRecommendationRatings] = useState<Record<string, RecommendationRating>>({});
  const [recommendationRatingsSummary, setRecommendationRatingsSummary] = useState<RecommendationRatingsSummary | null>(null);
  const [error, setError] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [promptSettingsOpen, setPromptSettingsOpen] = useState(false);
  // Индекс, очереди, веса и подборки живут отдельно на каждом диске, поэтому
  // экран работает с одним выбранным диском, а не со всеми сразу: по умолчанию
  // это активный диск, как было до появления выбора.
  const [disks, setDisks] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedDisk, setSelectedDisk] = useState("");
  // Загрузка данных ждёт список дисков: иначе первый запрос ушёл бы за
  // активный диск, а сразу за ним второй — за выбранный, и полный индекс
  // качался бы дважды.
  const [disksReady, setDisksReady] = useState(false);
  const weightsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const weightsAbortRef = useRef<AbortController | null>(null);

  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);
  const selectedRecommendation = useMemo(
    () => recommendations.find(recommendation => recommendation.id === selectedRecommendationId) || null,
    [recommendations, selectedRecommendationId]
  );

  /** Каждый запрос этого экрана адресован конкретному диску. */
  const withDisk = useCallback((url: string) => {
    if (!selectedDisk) return url;
    return `${url}${url.includes("?") ? "&" : "?"}groupId=${encodeURIComponent(selectedDisk)}`;
  }, [selectedDisk]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/my/disks")
      .then(res => res.json())
      .then((data: { groups?: Array<{ id: string; name: string; role?: string }>; activeGroupId?: string }) => {
        if (cancelled) return;
        // Диск-бэкап — копия другого диска; индексировать его отдельно смысла нет.
        const list = (data.groups ?? []).filter(group => group.role !== "backup").map(group => ({ id: group.id, name: group.name }));
        setDisks(list);
        const preferred = list.find(disk => disk.id === data.activeGroupId) ?? list[0];
        if (preferred) setSelectedDisk(preferred.id);
        setDisksReady(true);
      })
      // Список дисков не пришёл — экран работает по активному диску, как раньше.
      .catch(() => { if (!cancelled) setDisksReady(true); });
    return () => { cancelled = true; };
  }, []);

  // Другой диск — другая библиотека, очередь и подборки: то, что уже на экране,
  // относится к прежнему диску, поэтому убирается до прихода новых данных.
  useEffect(() => {
    setSelectedRecommendationId(null);
    setPickerFor(null);
    setDiagnosticResults([]);
    setUserStatesById({});
    setFailedJobs(null);
    setFailedOpen(false);
    setEvalResult(null);
    setRecommendationRatings({});
    setRecommendationRatingsSummary(null);
    setIndexStats(null);
    setTaxonomy(null);
  }, [selectedDisk]);

  const childrenByPath = useMemo(() => {
    const map = new Map<string, DiskItem[]>();
    for (const item of diskItems) {
      const bucket = map.get(item.path) || [];
      bucket.push(item);
      map.set(item.path, bucket);
    }
    for (const [path, items] of map) {
      map.set(path, [...items].sort((a, b) => {
        if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
        const aName = a.type === "folder" ? a.name || a.filename || "" : a.filename;
        const bName = b.type === "folder" ? b.name || b.filename || "" : b.filename;
        return aName.localeCompare(bName);
      }));
    }
    return map;
  }, [diskItems]);

  // Which fetchData call is current. The full index of a big disk takes
  // seconds; switching disks meanwhile let disk A's answer land after disk B
  // was selected, so the screen showed A's books while every action — retry,
  // ratings, the reader — went to B.
  const dataRequestRef = useRef(0);

  const fetchData = useCallback(async () => {
    if (!disksReady) return;
    const requestId = ++dataRequestRef.current;
    const isCurrent = () => requestId === dataRequestRef.current;
    setLoading(true);
    setError("");
    try {
      const [indexRes, recommendationsRes] = await Promise.all([
        fetch(withDisk("/api/disk-index")),
        fetch(withDisk("/api/books/recommendations")),
      ]);
      if (!isCurrent()) return;
      if (!indexRes.ok || !recommendationsRes.ok) throw new Error("Не удалось загрузить данные");
      const index = await indexRes.json();
      const recommendationData = await recommendationsRes.json();
      if (!isCurrent()) return;
      // The full index names its disk once, not per row; the reader needs it on
      // the book itself, or its stream link falls back to the default disk.
      const indexGroupId: string | undefined = typeof index.groupId === "string" ? index.groupId : undefined;
      const allItems: DiskItem[] = Object.values(index.items as Record<string, DiskItem[]>).flat()
        .map(item => item.type === "file" && indexGroupId !== undefined ? { ...item, groupId: indexGroupId } : item);
      const allBooks = allItems.filter(isBook);
      setDiskItems(allItems);
      setBooks(allBooks);
      const normalized = (recommendationData.recommendations || []).map(normalizeRecommendation) as SavedBookRecommendation[];
      setRecommendations(normalized);
      refreshIndexStats();
      const ids = normalized.map(item => item.id);
      if (ids.length > 0) {
        try {
          const res = await fetch(withDisk(`/api/books/recommendation-ratings?ids=${encodeURIComponent(ids.join(","))}`));
          const data = await res.json().catch(() => ({}));
          if (!isCurrent()) return;
          if (res.ok) {
            if (Array.isArray(data.ratings)) {
              setRecommendationRatings(prev => {
                const next = { ...prev };
                for (const rating of data.ratings as RecommendationRating[]) next[rating.recommendationId] = rating;
                return next;
              });
            }
            if (data.summary) setRecommendationRatingsSummary(data.summary);
          }
        } catch {}
      }
    } catch {
      if (isCurrent()) setError("Не удалось загрузить аналитику");
    } finally {
      // A superseded call leaves the spinner to the call that replaced it.
      if (isCurrent()) setLoading(false);
    }
  }, [disksReady, withDisk]);

  useEffect(() => { fetchData(); }, [fetchData]);

  useEffect(() => {
    return () => {
      if (weightsSaveTimerRef.current) clearTimeout(weightsSaveTimerRef.current);
      weightsAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const hasPending = (indexStats?.pendingJobs ?? 0) > 0 || (indexStats?.runningJobs ?? 0) > 0;
    const workerActive = workerStatus?.running === true && workerStatus?.paused !== true;
    if (!hasPending && !workerActive) return;
    const timer = setInterval(() => { refreshIndexStats(); }, 3000);
    return () => clearInterval(timer);
  }, [indexStats?.pendingJobs, indexStats?.runningJobs, workerStatus?.running, workerStatus?.paused]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (readerContext) setReaderContext(null);
      else if (pickerFor) setPickerFor(null);
      else if (selectedRecommendationId) setSelectedRecommendationId(null);
      else if (failedOpen) setFailedOpen(false);
      else if (mobileMenuOpen) setMobileMenuOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [readerContext, pickerFor, selectedRecommendationId, failedOpen, mobileMenuOpen]);

  const saveRecommendation = (next: SavedBookRecommendation) => {
    const normalized = normalizeRecommendation(next);
    setRecommendations(prev => [normalized, ...prev.filter(item => item.id !== normalized.id)]);
    if (pickerFor?.id === normalized.id) setPickerFor(normalized);
  };

  const applyIndexResponse = useCallback((data: SearchIndexResponse) => {
    if (data.taxonomy !== undefined) setTaxonomy(data.taxonomy);
    if (data.stats !== undefined) setIndexStats(data.stats);
    if (data.worker !== undefined) setWorkerStatus(data.worker);
    if (data.evalSet !== undefined) setEvalSet(data.evalSet);
    if (data.weights !== undefined) setWeights(data.weights);
    if (data.defaultWeights !== undefined) setDefaultWeights(data.defaultWeights);
  }, []);

  const refreshIndexStats = async () => {
    try {
      const res = await fetch(withDisk("/api/books/search-index"));
      const data = await res.json().catch(() => ({})) as SearchIndexResponse;
      if (res.ok) {
        applyIndexResponse(data);
      } else {
        setError(data.error ?? "Не удалось обновить статистику индекса");
      }
    } catch {
      setError("Не удалось обновить статистику индекса");
    }
  };

  const loadFailedJobs = useCallback(async () => {
    setFailedLoading(true);
    try {
      const res = await fetch(withDisk("/api/books/search-index?failed=1"));
      const data = await res.json().catch(() => ({})) as { failed?: FailedIndexJobList; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Не удалось загрузить список битых файлов");
      setFailedJobs(data.failed ?? { items: [], total: 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить список битых файлов");
    } finally {
      setFailedLoading(false);
    }
  }, [withDisk]);

  const toggleFailedPanel = () => setFailedOpen(open => !open);

  /** Puts a book (or every failure) back in the queue and refreshes both lists. */
  const retryFailed = async (bookId?: number) => {
    if (retryingBookId !== null) return;
    setRetryingBookId(bookId ?? 0);
    setError("");
    try {
      const params = bookId ? `&bookId=${bookId}` : "";
      const res = await fetch(withDisk(`/api/books/search-index?action=retry-failed${params}`), { method: "POST" });
      const data = await res.json().catch(() => ({})) as SearchIndexResponse;
      if (!res.ok) throw new Error(data.error ?? "Не удалось повторить обработку");
      applyIndexResponse(data);
      if (data.worker?.running !== true) {
        const startRes = await fetch(withDisk(`/api/books/search-index?action=start-worker`), { method: "POST" });
        const startData = await startRes.json().catch(() => ({})) as SearchIndexResponse;
        if (startRes.ok) applyIndexResponse(startData);
      }
      await loadFailedJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось повторить обработку");
    } finally {
      setRetryingBookId(null);
    }
  };

  // The open list follows the counter it was opened from: the worker keeps
  // running underneath, and a stale list of files would be worse than none.
  useEffect(() => {
    if (!failedOpen) return;
    void loadFailedJobs();
  }, [failedOpen, indexStats?.failedJobs, loadFailedJobs]);

  const saveWeights = useCallback(async (next: SearchWeights) => {
    weightsAbortRef.current?.abort();
    const controller = new AbortController();
    weightsAbortRef.current = controller;
    try {
      const res = await fetch(withDisk("/api/books/search-index?action=set-weights"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({})) as SearchIndexResponse;
      if (!res.ok) throw new Error(data.error ?? "Не удалось сохранить веса поиска");
      applyIndexResponse(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Не удалось сохранить веса поиска");
    }
  }, [applyIndexResponse, withDisk]);

  const updateWeights = (next: SearchWeights) => {
    setWeights(next);
    setError("");
    if (weightsSaveTimerRef.current) clearTimeout(weightsSaveTimerRef.current);
    weightsSaveTimerRef.current = setTimeout(() => { saveWeights(next); }, 350);
  };

  const resetWeights = async () => {
    if (!defaultWeights) return;
    if (weightsSaveTimerRef.current) clearTimeout(weightsSaveTimerRef.current);
    weightsAbortRef.current?.abort();
    setWeights(defaultWeights);
    setError("");
    try {
      const res = await fetch(withDisk("/api/books/search-index?action=reset-weights"), { method: "POST" });
      const data = await res.json().catch(() => ({})) as SearchIndexResponse;
      if (!res.ok) throw new Error(data.error ?? "Не удалось сбросить веса поиска");
      applyIndexResponse(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сбросить веса поиска");
    }
  };

  const updateUserState = async (bookId: number, patch: Partial<Pick<BookUserState, "status" | "rating" | "notes">>) => {
    try {
      const res = await fetch(withDisk("/api/books/user-state"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookId, ...patch }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.state) {
        setUserStatesById(prev => ({ ...prev, [bookId]: data.state }));
      }
    } catch {}
  };

  const updateRecommendationRating = async (recommendation: SavedBookRecommendation, patch: { verdict?: RecommendationRating["verdict"]; score?: number | null; notes?: string }) => {
    const existing = recommendationRatings[recommendation.id];
    const verdict = patch.verdict ?? existing?.verdict ?? "partial";
    try {
      const res = await fetch(withDisk("/api/books/recommendation-ratings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recommendationId: recommendation.id,
          topic: recommendation.topic,
          verdict,
          ...(patch.score !== undefined ? { score: patch.score } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.rating) setRecommendationRatings(prev => ({ ...prev, [recommendation.id]: data.rating }));
        if (data.summary) setRecommendationRatingsSummary(data.summary);
      }
    } catch {}
  };

  const loadUserStatesForResults = useCallback(async (results: SearchDiagnosticResult[]) => {
    if (results.length === 0) return;
    const ids = results.map(item => item.id).filter(id => !(id in userStatesById));
    if (ids.length === 0) return;
    try {
      const res = await fetch(withDisk(`/api/books/user-state?ids=${ids.join(",")}`));
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.states)) {
        setUserStatesById(prev => {
          const next = { ...prev };
          for (const state of data.states as BookUserState[]) next[state.bookId] = state;
          return next;
        });
      }
    } catch {}
  }, [userStatesById, withDisk]);

  const runIndexAction = async (action: string, params = "") => {
    if (indexBusy || indexAction) return;
    setIndexBusy(true);
    setIndexAction(action);
    setError("");
    try {
      const res = await fetch(withDisk(`/api/books/search-index?action=${action}${params}`), { method: "POST" });
      const data = await res.json().catch(() => ({})) as SearchIndexResponse;
      if (!res.ok) throw new Error(data.error ?? "Не удалось выполнить действие с индексом");
      applyIndexResponse(data);

      if (action.startsWith("enqueue-")) {
        const queued = (data.queuedExtractTextJobs ?? 0) + (data.queuedEmbeddingJobs ?? 0) + (data.queuedMetadataJobs ?? 0) + (data.queuedAiMetadataJobs ?? 0) + (data.queuedCoverJobs ?? 0) + (data.queuedCaptionJobs ?? 0) + (data.queuedCategorizeJobs ?? 0);
        if (queued > 0 && data.worker?.running !== true) {
          const startRes = await fetch(withDisk(`/api/books/search-index?action=start-worker`), { method: "POST" });
          const startData = await startRes.json().catch(() => ({})) as SearchIndexResponse;
          if (!startRes.ok) throw new Error(startData.error ?? "Очередь создана, но worker не запустился");
          applyIndexResponse(startData);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выполнить действие с индексом");
    } finally {
      setIndexBusy(false);
      setIndexAction(null);
    }
  };

  const saveDiagnosticAsEval = async () => {
    const query = diagnosticQuery.trim();
    const expectedBookIds = diagnosticResults.map(result => result.id);
    if (!query || expectedBookIds.length === 0 || evalBusy) return;
    setEvalBusy(true);
    setError("");
    try {
      const res = await fetch(withDisk("/api/books/search-index?action=save-eval-query"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, expectedBookIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось сохранить эталон");
      setEvalSet(data.evalSet || null);
      setIndexStats(data.stats || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить эталон");
    } finally {
      setEvalBusy(false);
    }
  };

  const runQualityEval = async () => {
    if (evalBusy) return;
    setEvalBusy(true);
    setError("");
    try {
      const res = await fetch(withDisk("/api/books/search-index?action=run-eval"), { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось посчитать качество");
      setEvalResult(data.evalResult || null);
      setEvalSet(data.evalSet || null);
      setIndexStats(data.stats || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось посчитать качество");
    } finally {
      setEvalBusy(false);
    }
  };

  const runDiagnosticSearch = async () => {
    const query = diagnosticQuery.trim();
    if (!query || diagnosticLoading) return;
    setDiagnosticLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ q: query, limit: "10" });
      if (excludeRead) params.set("excludeRead", "1");
      if (collapseEditions) params.set("collapseEditions", "1");
      const res = await fetch(withDisk(`/api/books/search?${params.toString()}`));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось выполнить поиск");
      const results = Array.isArray(data.results) ? data.results : [];
      setDiagnosticResults(results);
      loadUserStatesForResults(results);
      if (typeof data.indexedBookCount === "number") {
        setIndexStats(prev => prev ? { ...prev, totalBooks: data.indexedBookCount } : prev);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выполнить поиск");
    } finally {
      setDiagnosticLoading(false);
    }
  };

  const generateRecommendation = async (existing?: SavedBookRecommendation) => {
    const nextTopic = (existing?.topic || topic).trim();
    if (!nextTopic || generatingId) return;
    // A refresh keeps the size the collection was built with; a new one uses the form.
    const nextBookCount = existing?.requestedBookCount || normalizeCollectionBookCount(bookCount);
    setGeneratingId(existing?.id || "new");
    setError("");
    try {
      const res = await fetch(withDisk("/api/books/recommendations"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: existing?.id, topic: nextTopic, bookCount: nextBookCount }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось сделать подборку");
      saveRecommendation(data);
      if (!existing) setTopic(nextTopic);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сделать подборку");
    } finally {
      setGeneratingId(null);
    }
  };

  const generateStudyPlan = async (recommendation: SavedBookRecommendation) => {
    if (planningId) return;
    setPlanningId(recommendation.id);
    setError("");
    try {
      const res = await fetch(withDisk("/api/books/recommendations"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "study-plan", id: recommendation.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось составить план");
      saveRecommendation(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось составить план");
    } finally {
      setPlanningId(null);
    }
  };

  const reviewUserBook = async (recommendation: SavedBookRecommendation, book: BookItem) => {
    const key = `${recommendation.id}:${book.id}`;
    if (reviewingBookKey) return;
    setReviewingBookKey(key);
    setError("");

    const pendingBook: SavedRecommendedBook = {
      bookId: book.id,
      priority: recommendation.books.length + 1,
      userAdded: true,
      aiStatus: "pending",
      aiReason: "AI анализирует, действительно ли эта книга нужна для запроса.",
      keyQuestions: [],
    };
    saveRecommendation({
      ...recommendation,
      books: [...recommendation.books.filter(item => item.bookId !== book.id), pendingBook],
      bookIds: [...recommendation.bookIds.filter(id => id !== book.id), book.id],
      updatedAt: Date.now(),
    });

    try {
      const res = await fetch(withDisk("/api/books/recommendations"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "review-book", id: recommendation.id, bookId: book.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось проверить книгу");
      saveRecommendation(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось проверить книгу");
    } finally {
      setReviewingBookKey(null);
    }
  };

  const formatDate = (value: number) => {
    if (!value) return "";
    return new Date(value).toLocaleString([], { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  };

  const formatLatency = (value: number | null | undefined) => {
    if (typeof value !== "number") return "нет данных";
    return `${value} мс`;
  };

  const formatRecall = (value: number | null | undefined) => {
    if (typeof value !== "number") return "нет данных";
    return `${Math.round(value * 100)}%`;
  };

  const queueActions: Array<{
    type: string;
    label: string;
    enqueueAction: string;
    cancelAction: string;
    icon: ReactNode;
    title?: string;
  }> = [
    { type: "embedding", label: "Embeddings", enqueueAction: "enqueue-embeddings", cancelAction: "cancel-embeddings", icon: <Database size={16} />, title: "Посчитать векторы для смыслового поиска у книг, где их ещё нет. Без них вес semantic по книге не работает" },
    { type: "extract-text", label: "Extract", enqueueAction: "enqueue-extract-text", cancelAction: "cancel-extract-text", icon: <FileText size={16} />, title: "Вытащить оглавление и первые страницы из файлов. Нужен для AI metadata и для веса content" },
    { type: "cover", label: "Covers", enqueueAction: "enqueue-cover", cancelAction: "cancel-cover", icon: <ImageIcon size={16} />, title: "Заранее достать обложки, чтобы страница книг открывалась из кеша. epub — обложка из самого файла, pdf и djvu — первая страница, отрисованная на сервере" },
    { type: "extract-metadata", label: "Metadata", enqueueAction: "enqueue-metadata", cancelAction: "cancel-metadata", icon: <FilePlus2 size={16} />, title: "Прочитать метаданные из самих файлов (epub, pdf, fb2): автор, год, описание. Заполняет только пустые поля, уже введённые данные не трогает. Если файл назван источником (156686.epub), именем становится название книги из метаданных. Бесплатно, LLM не участвует" },
    { type: "caption-sync", label: "Captions", enqueueAction: "enqueue-captions", cancelAction: "cancel-captions", icon: <FileText size={16} />, title: "Записать найденные автора, год и описание обратно в подписи файлов в Telegram. Оттуда их читает Rebuild, поэтому без этого извлечённые данные живут только в локальной базе. Идёт медленно (20 файлов в минуту) — это записи в Telegram, а не чтения" },
    { type: "categorize", label: "Categories", enqueueAction: "enqueue-categorize", cancelAction: "cancel-categorize", icon: <FolderTree size={16} />, title: "Разложить книги по рубрикатору: LLM выбирает для каждой книги одну категорию из собранного списка и ничего не придумывает сама. Берёт книги без категории и книги с категорией, которой в рубрикаторе нет. Платные запросы к OpenRouter, книги уходят пачками по 20. Сначала нужен «Рубрикатор»" },
    { type: "ai-metadata", label: "AI metadata", enqueueAction: "enqueue-ai-metadata", cancelAction: "cancel-ai-metadata", icon: <Sparkles size={16} />, title: "LLM дописывает описание и теги книгам, у которых их нет — по названию и первым страницам. Платные запросы к OpenRouter, сначала имеет смысл прогнать Extract и Metadata" },
  ];

  const openPicker = (recommendation: SavedBookRecommendation) => {
    setPickerFor(recommendation);
    setPickerPath("/");
    setPickerSearch("");
  };

  const renderSearchDiagnostics = () => (
    <section className={styles["diagnostics"]}>
      <div className={styles["diagnosticTop"]}>
        <div>
          <h2>Индекс поиска</h2>
          <p>{indexStats ? `${indexStats.totalBooks} книг · ${indexStats.booksWithDescription} с описанием · ${indexStats.booksWithExtractedText} с текстом · ${indexStats.booksWithEmbeddings} с embeddings` : "Статистика индекса недоступна"}</p>
        </div>
        <div className={styles["cardActions"]}>
          <button className={styles["iconBtn"]} onClick={refreshIndexStats} title="Обновить статистику" aria-label="Обновить статистику">
            <RefreshCw size={16} />
          </button>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("rebuild")} disabled={indexBusy}>
            <RefreshCw size={16} className={indexAction === "rebuild" ? styles["spin"] : ""} /> {indexAction === "rebuild" ? "Индекс..." : "Rebuild"}
          </button>
        </div>
      </div>

      {indexStats && (
        <div className={styles["diagnosticStats"]}>
          <span>очередь {indexStats.pendingJobs}</span>
          <span>в работе {indexStats.runningJobs}</span>
          {indexStats.failedJobs > 0 ? (
            <button
              type="button"
              className={styles["statButton"]}
              onClick={toggleFailedPanel}
              aria-expanded={failedOpen}
              title="Показать файлы, которые индексатор не смог прочитать"
            >
              <AlertCircle size={13} /> ошибки {indexStats.failedJobs}
            </button>
          ) : (
            <span>ошибки 0</span>
          )}
          <span>avg {formatLatency(indexStats.averageSearchLatencyMs)}</span>
          <span>p95 {formatLatency(indexStats.p95SearchLatencyMs)}</span>
          <span>замеров {indexStats.searchLatencySamples}</span>
          <span>rebuild {indexStats.lastRebuildAt ? formatDate(indexStats.lastRebuildAt) : "нет данных"}</span>
          {indexStats.activeEmbeddingModel && <span>model {indexStats.activeEmbeddingModel}</span>}
          {indexStats.staleEmbeddingRows > 0 && <span>stale embeddings {indexStats.staleEmbeddingRows}</span>}
          {indexStats.booksWithoutAuthor !== undefined && indexStats.booksWithoutAuthor > 0 && <span>без автора {indexStats.booksWithoutAuthor}</span>}
          {indexStats.booksWithoutDescription !== undefined && indexStats.booksWithoutDescription > 0 && <span>без описания {indexStats.booksWithoutDescription}</span>}
          {indexStats.booksWithoutTags !== undefined && indexStats.booksWithoutTags > 0 && <span>без тегов {indexStats.booksWithoutTags}</span>}
          {indexStats.editionGroupCount !== undefined && indexStats.editionGroupCount > 0 && <span>edition groups {indexStats.editionGroupCount} (дубли {indexStats.duplicateBookCount ?? 0})</span>}
          {indexStats.readBookCount !== undefined && indexStats.readBookCount > 0 && <span>прочитано {indexStats.readBookCount}</span>}
          {indexStats.ratedBookCount !== undefined && indexStats.ratedBookCount > 0 && <span>с рейтингом {indexStats.ratedBookCount}</span>}
          {evalSet && <span>eval {evalSet.evaluatedQueryCount}/{evalSet.queryCount}</span>}
          <span>{formatSize(indexStats.dbSizeBytes)}</span>
        </div>
      )}

      {failedOpen && (
        <div className={styles["failedPanel"]}>
          <div className={styles["failedHeader"]}>
            <strong>Не удалось прочитать{failedJobs ? ` · ${failedJobs.total} файлов` : ""}</strong>
            <div className={styles["failedActions"]}>
              <button className={styles["indexButton"]} onClick={() => loadFailedJobs()} disabled={failedLoading}>
                <RefreshCw size={16} className={failedLoading ? styles["spin"] : ""} /> Обновить
              </button>
              <button
                className={styles["indexButton"]}
                onClick={() => retryFailed()}
                disabled={retryingBookId !== null || !failedJobs || failedJobs.total === 0}
                title="Вернуть все эти файлы в очередь. Имеет смысл после того, как файлы перезалиты — иначе они упадут снова"
              >
                <RefreshCw size={16} /> Повторить все
              </button>
              <button className={styles["iconBtn"]} onClick={() => setFailedOpen(false)} title="Закрыть" aria-label="Закрыть список ошибок">
                <X size={16} />
              </button>
            </div>
          </div>

          {failedLoading && !failedJobs && <p className={styles["panelHint"]}>Загружаю список...</p>}

          {failedJobs && failedJobs.items.length > 0 && (
            <div className={styles["failedList"]}>
              {failedJobs.items.map(item => (
                <div key={item.bookId} className={styles["failedRow"]}>
                  <span className={styles["failedFile"]}>
                    {/* The id is a message id, meaningful on one disk only: without
                        the disk the library opened the book with that id on its
                        own default disk — another book, or none. */}
                    <Link
                      href={`/books?book=${item.bookId}${selectedDisk !== "" ? `&groupId=${encodeURIComponent(selectedDisk)}` : ""}`}
                      title={`${item.path}/${item.filename}`}
                    >
                      {item.filename || `#${item.bookId}`}
                    </Link>
                    <small>{item.path} · {formatSize(item.size)} · {formatDate(item.updatedAt)}</small>
                  </span>
                  <span className={styles["failedReason"]} title={item.error}>{item.error}</span>
                  <span className={styles["failedActions"]}>
                    {item.types.map(type => <em key={type} className={styles["failedType"]}>{type}</em>)}
                    <button
                      className={styles["iconBtn"]}
                      onClick={() => retryFailed(item.bookId)}
                      disabled={retryingBookId !== null}
                      title="Прочитать этот файл заново"
                      aria-label="Прочитать этот файл заново"
                    >
                      <RefreshCw size={16} className={retryingBookId === item.bookId ? styles["spin"] : ""} />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}

          {failedJobs && failedJobs.items.length === 0 && !failedLoading && (
            <p className={styles["panelHint"]}>Битых файлов нет.</p>
          )}

          {failedJobs && failedJobs.total > failedJobs.items.length && (
            <p className={styles["panelHint"]}>Показаны первые {failedJobs.items.length} из {failedJobs.total}.</p>
          )}

          <p className={styles["panelHint"]}>
            Эти файлы не удалось разобрать: чаще всего внутри лежит не то, что обещает расширение — например PDF, переименованный в <b>.epub</b>, или обрезанная закачка.
            {" "}Такие книги не попадают ни в текстовый поиск, ни в кеш обложек. Клик по имени открывает книгу в библиотеке — там её можно перезалить, удалить или отметить как битую.
            {" "}Повторные прогоны Extract и Covers их больше не трогают, поэтому счётчик не растёт; кнопка <b>Повторить</b> возвращает файл в очередь вручную.
          </p>
        </div>
      )}

      {weights && defaultWeights && (
        <div className={styles["qualityPanel"]}>
          <div className={styles["qualityStats"]}>
            <strong>Веса поиска</strong>
            <span style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
              {(["keyword", "semantic", "metadata", "exact", "content"] as const).map(key => (
                <label key={key} title={WEIGHT_HINTS[key]} style={{ display: "flex", flexDirection: "column", fontSize: "12px", minWidth: "120px", cursor: "help" }}>
                  {key} {weights[key].toFixed(2)}
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={weights[key]}
                    onChange={e => updateWeights({ ...weights, [key]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </span>
          </div>
          <div className={styles["workerActions"]}>
            <button className={styles["indexButton"]} onClick={resetWeights} title="Вернуть заводские значения: keyword 0.45 · semantic 0.35 · metadata 0.10 · exact 0.07 · content 0.03">
              <RefreshCw size={16} /> Сбросить веса
            </button>
          </div>
          <p className={styles["panelHint"]}>
            Из чего складывается место книги в выдаче: <b>keyword</b> — совпадение слов запроса, <b>semantic</b> — близость по смыслу,
            {" "}<b>metadata</b> — полнота карточки книги, <b>exact</b> — точное совпадение названия, <b>content</b> — извлечён текст книги.
            {" "}Наведите на ползунок, чтобы прочитать подробнее.
            {" "}Важна пропорция весов, а не их сумма: правьте по одному ползунку на 0.05–0.1, затем прогоняйте тестовый поиск ниже и <b>Eval</b> — recall должен расти, а не падать.
            {" "}Значения применяются сразу и действуют на весь поиск по библиотеке, включая подборки.
          </p>
        </div>
      )}

      <div className={styles["qualityPanel"]}>
        <div className={styles["qualityStats"]}>
          <strong>Quality eval</strong>
          <span>{evalSet ? `${evalSet.queryCount} запросов · ${evalSet.expectedBookCount} эталонных книг` : "набор не создан"}</span>
          {evalResult && <em>recall@20 {formatRecall(evalResult.recallAt20)} · recall@50 {formatRecall(evalResult.recallAt50)} · без metadata top20 {evalResult.noMetadataTop20}</em>}
        </div>
        <div className={styles["workerActions"]}>
          <button className={styles["indexButton"]} onClick={saveDiagnosticAsEval} disabled={evalBusy || diagnosticResults.length === 0} title="Сохранить текущую выдачу тестового поиска как правильный ответ для этого запроса. Кнопка доступна, когда ниже есть результаты поиска">
            <CheckCircle2 size={16} /> Эталон
          </button>
          <button className={styles["indexButton"]} onClick={runQualityEval} disabled={evalBusy || !evalSet || evalSet.evaluatedQueryCount === 0} title="Повторить все сохранённые эталонные запросы и посчитать, какая доля эталонных книг вернулась в топ-20 и топ-50">
            <ListChecks size={16} /> {evalBusy ? "Считаю..." : "Eval"}
          </button>
        </div>
        <p className={styles["panelHint"]}>
          Линейка для весов поиска: показывает, стало после правки лучше или хуже, вместо «на глаз».
          {" "}Как пользоваться: введите запрос в тестовом поиске ниже, нажмите <b>Найти</b>, убедитесь, что выдача правильная, и нажмите <b>Эталон</b> — она сохранится как верный ответ для этого запроса.
          {" "}Наберите 5–10 разных запросов и жмите <b>Eval</b>.
          {" "}<b>recall@20 / recall@50</b> — какая доля эталонных книг вернулась в топ-20 и топ-50, больше — лучше.
          {" "}<b>без metadata top20</b> — сколько книг в топ-20 с полупустыми карточками, меньше — лучше (лечится кнопками Metadata и AI metadata).
        </p>
      </div>

      <div className={styles["workerPanel"]}>
        <div className={styles["workerStatus"]}>
          <strong>{workerStatus?.running ? workerStatus.paused ? "Worker на паузе" : workerStatus.hasLease === false ? "Worker ждёт лиз" : workerStatus.processing ? "Worker обрабатывает" : "Worker запущен" : "Worker остановлен"}</strong>
          <span>
            {workerStatus?.lastTickAt ? `тик ${formatDate(workerStatus.lastTickAt)}` : "тик ещё не выполнялся"}
            {workerStatus ? ` · ok ${workerStatus.lastCompleted} · fail ${workerStatus.lastFailed}` : ""}
          </span>
          {indexStats && Object.keys(indexStats.pendingByType ?? {}).length > 0 && (
            <span>
              {Object.entries(indexStats.pendingByType).map(([type, count]) => (
                <em key={type}>{type}: {count}</em>
              ))}
            </span>
          )}
          {workerStatus?.lastError && <em>{workerStatus.lastError}</em>}
        </div>
        <div className={styles["workerActions"]}>
          {queueActions.map(action => {
            const pending = indexStats?.pendingByType?.[action.type] ?? 0;
            return (
              <Fragment key={action.type}>
                <button className={`${styles["indexButton"]} ${pending > 0 ? styles["indexButtonActive"] : ""}`} onClick={() => runIndexAction(action.enqueueAction, "&limit=100000")} disabled={indexBusy} title={action.title}>
                  {action.icon} {action.label}{pending > 0 ? ` (${pending})` : ""}
                </button>
                {pending > 0 && (
                  <button className={styles["iconBtn"]} onClick={() => runIndexAction(action.cancelAction)} disabled={indexBusy} title={`Очистить очередь ${action.label}`} aria-label={`Очистить очередь ${action.label}`}>
                    <X size={16} />
                  </button>
                )}
              </Fragment>
            );
          })}
          <button className={styles["indexButton"]} onClick={() => runIndexAction("build-categories")} disabled={indexBusy} title="Собрать рубрикатор: LLM смотрит несколько случайных выборок из библиотеки и предлагает один общий список широких категорий (обычно 15–30). Категории заводятся в том же каталоге, что и созданные вручную, поэтому фильтр в списке книг их сразу видит. Несколько платных запросов на всю библиотеку — не на книгу. Раскладку запускает кнопка Categories">
            <Layers size={16} className={indexAction === "build-categories" ? styles["spin"] : ""} /> {indexAction === "build-categories" ? "Рубрикатор..." : "Рубрикатор"}
          </button>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("rebuild-editions")} disabled={indexBusy} title="Пересобрать группы изданий: одна и та же книга в разных файлах и форматах склеивается в одну запись. От этого зависит галочка «Свернуть издания» и счётчик дублей. Запускать после крупной загрузки книг">
            <BookOpen size={16} /> Editions
          </button>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("cleanup-embeddings")} disabled={indexBusy || !indexStats?.staleEmbeddingRows}>
            <Trash2 size={16} /> Cleanup
          </button>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("export-db")} disabled={indexBusy} title="Сохранить снимок базы поиска в data/backups/book-search-<дата>.db. Резервная копия индекса — делайте её перед Rebuild или Cleanup, файл никуда не выгружается">
            <Download size={16} /> Export
          </button>
          <button className={styles["iconBtn"]} onClick={() => runIndexAction("start-worker")} disabled={indexBusy || workerStatus?.running === true} title="Запустить worker" aria-label="Запустить worker">
            <Play size={16} />
          </button>
          <button className={styles["iconBtn"]} onClick={() => runIndexAction("pause-worker")} disabled={indexBusy || workerStatus?.running !== true || workerStatus?.paused === true} title="Пауза worker" aria-label="Пауза worker">
            <Pause size={16} />
          </button>
          <button className={styles["iconBtn"]} onClick={() => runIndexAction("resume-worker")} disabled={indexBusy || workerStatus?.running !== true || workerStatus?.paused !== true} title="Продолжить worker" aria-label="Продолжить worker">
            <Play size={16} />
          </button>
          <button className={styles["iconBtn"]} onClick={() => runIndexAction("stop-worker")} disabled={indexBusy || workerStatus?.running !== true} title="Остановить worker" aria-label="Остановить worker">
            <Square size={16} />
          </button>
        </div>
        {taxonomy && (
          <div className={styles["taxonomyRow"]}>
            <button
              type="button"
              className={styles["taxonomyToggle"]}
              onClick={() => setTaxonomyOpen(open => !open)}
              aria-expanded={taxonomyOpen}
              title={`Собран ${formatDate(taxonomy.updatedAt)} моделью ${taxonomy.model} по выборке из ${taxonomy.sampled} книг`}
            >
              <FolderTree size={13} /> рубрикатор {taxonomy.categories.length}
            </button>
            {taxonomyOpen && taxonomy.categories.map(category => (
              <span key={category.id} title={category.description || category.id}>{category.name}</span>
            ))}
          </div>
        )}
      </div>

      <div className={styles["diagnosticSearch"]}>
        <div className={styles["diagnosticInput"]}>
          <Search size={16} />
          <input value={diagnosticQuery} onChange={e => setDiagnosticQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") runDiagnosticSearch(); }} placeholder="Тестовый поиск" />
        </div>
        <button className={styles["indexButton"]} onClick={runDiagnosticSearch} disabled={diagnosticLoading}>
          <Search size={16} /> {diagnosticLoading ? "Поиск..." : "Найти"}
        </button>
        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px" }}>
          <input type="checkbox" checked={excludeRead} onChange={e => setExcludeRead(e.target.checked)} />
          Скрыть прочитанные
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px" }}>
          <input type="checkbox" checked={collapseEditions} onChange={e => setCollapseEditions(e.target.checked)} />
          Свернуть издания
        </label>
      </div>

      {diagnosticResults.length > 0 && (
        <div className={styles["diagnosticResults"]}>
          {diagnosticResults.map(result => {
            const state = userStatesById[result.id];
            const status = state?.status ?? "unread";
            const rating = state?.rating ?? 0;
            return (
              <div key={result.id} className={styles["diagnosticResult"]}>
                <strong>{result.filename}</strong>
                <span>{[result.author, result.year, result.path].filter(Boolean).join(" · ")}</span>
                <small>{result.combinedScore.toFixed(3)} · kw {result.keywordScore.toFixed(3)} · sem {result.semanticScore.toFixed(3)}</small>
                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", marginTop: "4px" }}>
                  <select value={status} onChange={e => updateUserState(result.id, { status: e.target.value as BookUserState["status"] })}>
                    <option value="unread">не читал</option>
                    <option value="reading">читаю</option>
                    <option value="read">прочитано</option>
                    <option value="skipped">пропустил</option>
                  </select>
                  <span style={{ display: "flex", gap: "2px" }}>
                    {[1, 2, 3, 4, 5].map(value => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => updateUserState(result.id, { rating: value === rating ? null : value })}
                        style={{ background: "transparent", border: "none", cursor: "pointer", color: value <= rating ? "#f5a623" : "#666", padding: "0 2px" }}
                        aria-label={`Рейтинг ${value}`}
                      >
                        ★
                      </button>
                    ))}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  const pickerItems = useMemo(() => {
    const items = childrenByPath.get(pickerPath) || [];
    const query = pickerSearch.trim().toLowerCase();
    if (!query) return items;
    return diskItems.filter(item => {
      if (item.type === "folder") return false;
      const filename = item.filename || "";
      const author = item.author || "";
      return isBook(item) && `${filename} ${author} ${item.path}`.toLowerCase().includes(query);
    });
  }, [childrenByPath, diskItems, pickerPath, pickerSearch]);

  const renderCompactCard = (recommendation: SavedBookRecommendation) => {
    const selectedBooks = recommendation.books
      .map(item => ({ entry: item, book: booksById.get(item.bookId) }))
      .filter((item): item is { entry: SavedRecommendedBook; book: BookItem } => Boolean(item.book));
    const approvedCount = recommendation.books.filter(item => item.aiStatus !== "rejected").length;
    const rejectedCount = recommendation.books.filter(item => item.aiStatus === "rejected").length;
    const previewText = recommendation.answer || recommendation.pitch || recommendation.mustHaveRationale || "Откройте подборку, чтобы посмотреть детали.";

    return (
      <article
        key={recommendation.id}
        className={styles["compactCard"]}
        role="button"
        tabIndex={0}
        onClick={() => setSelectedRecommendationId(recommendation.id)}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setSelectedRecommendationId(recommendation.id);
          }
        }}
      >
        <div className={styles["compactTop"]}>
          <div className={styles["compactIcon"]}><Sparkles size={18} /></div>
          <div className={styles["compactTitle"]}>
            <h2>{recommendation.title || "Подборка книг"}</h2>
            <span>{recommendation.topic}</span>
          </div>
        </div>
        <p className={styles["compactText"]}>{previewText}</p>
        <div className={styles["compactStats"]}>
          <span>{approvedCount} книг</span>
          <span>{recommendation.studyPlan ? "план готов" : "без плана"}</span>
          {rejectedCount > 0 && <span>{rejectedCount} отклонено</span>}
          {recommendationRatings[recommendation.id] && (
            <span>
              {recommendationRatings[recommendation.id]!.verdict === "helpful" ? "👍" : recommendationRatings[recommendation.id]!.verdict === "partial" ? "≈" : "👎"}
              {recommendationRatings[recommendation.id]!.score ? ` ${recommendationRatings[recommendation.id]!.score}★` : ""}
            </span>
          )}
        </div>
        {selectedBooks.length > 0 && (
          <div className={styles["compactBooks"]}>
            {selectedBooks.slice(0, 3).map(({ book }) => <span key={`${recommendation.id}-preview-${book.id}`}>{book.filename}</span>)}
          </div>
        )}
        <div className={styles["compactFooter"]}>
          <small>обновлено {formatDate(recommendation.updatedAt)}</small>
          <div className={styles["cardActions"]} onClick={e => e.stopPropagation()}>
            <button className={styles["iconBtn"]} onClick={() => openPicker(recommendation)} title="Добавить книгу из диска" aria-label="Добавить книгу из диска">
              <FilePlus2 size={16} />
            </button>
            <button className={styles["iconBtn"]} onClick={() => generateRecommendation(recommendation)} disabled={generatingId !== null} title="Обновить подборку" aria-label="Обновить подборку">
              <RefreshCw size={16} className={generatingId === recommendation.id ? styles["spin"] : ""} />
            </button>
          </div>
        </div>
      </article>
    );
  };

  const renderRecommendationDetail = (recommendation: SavedBookRecommendation) => {
    const selectedBooks = recommendation.books
      .map(item => ({ entry: item, book: booksById.get(item.bookId) }))
      .filter((item): item is { entry: SavedRecommendedBook; book: BookItem } => Boolean(item.book));
    const approvedCount = recommendation.books.filter(item => item.aiStatus !== "rejected").length;
    const retrieval = recommendation.retrievalDiagnostics;
    const rating = recommendationRatings[recommendation.id];
    const ratingScore = rating?.score ?? 0;

    return (
      <article className={styles["detailPage"]}>
        <div className={styles["detailToolbar"]}>
          <button className={styles["backButton"]} onClick={() => setSelectedRecommendationId(null)}>
            <ArrowLeft size={17} /> К подборкам
          </button>
          <div className={styles["cardActions"]}>
            <button className={styles["iconBtn"]} onClick={() => openPicker(recommendation)} title="Добавить книгу из диска" aria-label="Добавить книгу из диска">
              <FilePlus2 size={16} />
            </button>
            <button className={styles["iconBtn"]} onClick={() => generateRecommendation(recommendation)} disabled={generatingId !== null} title="Обновить подборку" aria-label="Обновить подборку">
              <RefreshCw size={16} className={generatingId === recommendation.id ? styles["spin"] : ""} />
            </button>
          </div>
        </div>

        <div className={styles["detailHero"]}>
          <div>
            <h1>{recommendation.title || "Подборка книг"}</h1>
            <div className={styles["meta"]}>
              {recommendation.topic} · обновлено {formatDate(recommendation.updatedAt)} · AI просмотрел книг: {recommendation.sourceBookCount}
              {recommendation.requestedBookCount ? ` · запрошено книг: ${recommendation.requestedBookCount}` : ""}
            </div>
            {retrieval && (
              <div className={styles["meta"]}>
                retrieval: {retrieval.shortlistedBookCount}/{retrieval.retrievedCandidateCount} кандидатов · {retrieval.semanticEnabled ? "semantic on" : "keyword only"} · {formatDate(retrieval.generatedAt)}
              </div>
            )}
          </div>
          <div className={styles["detailCounters"]}>
            <span>{approvedCount} книг</span>
            <span>{recommendation.studyPlan ? "план готов" : "план не создан"}</span>
          </div>
        </div>

        <div className={`${styles["section"]} ${styles["ratingPanel"]}`}>
          <strong>Оценка подборки:</strong>
          <div className={styles["ratingVerdicts"]}>
            {([
              { value: "helpful", label: "Полезно" },
              { value: "partial", label: "Частично" },
              { value: "not_helpful", label: "Не подошло" },
            ] as const).map(option => (
              <button
                key={option.value}
                type="button"
                className={styles["indexButton"]}
                style={{ opacity: rating?.verdict === option.value ? 1 : 0.65 }}
                onClick={() => updateRecommendationRating(recommendation, { verdict: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className={styles["ratingStars"]}>
            {[1, 2, 3, 4, 5].map(value => (
              <button
                key={value}
                type="button"
                onClick={() => updateRecommendationRating(recommendation, { score: value === ratingScore ? null : value })}
                className={styles["ratingStar"]}
                style={{ color: value <= ratingScore ? "#f5a623" : "#666" }}
                aria-label={`Балл ${value}`}
              >
                ★
              </button>
            ))}
          </span>
          <input
            type="text"
            placeholder="Заметка к оценке (опционально)"
            defaultValue={rating?.notes ?? ""}
            className={styles["ratingNoteInput"]}
            onBlur={e => {
              const next = e.target.value;
              if (next !== (rating?.notes ?? "")) updateRecommendationRating(recommendation, { notes: next });
            }}
          />
        </div>

        <div className={styles["summaryGrid"]}>
          <div className={styles["summaryBlock"]}>
            <span>Короткий ответ</span>
            <p>{recommendation.answer || recommendation.pitch || "AI пока не добавил развёрнутый ответ. Обновите подборку."}</p>
          </div>
          <div className={styles["summaryBlock"]}>
            <span>Почему это must-have</span>
            <p>{recommendation.mustHaveRationale || "Подборка построена по совпадению темы, метаданных, тегов и описаний книг."}</p>
          </div>
        </div>

        {recommendation.learningPath.length > 0 && (
          <section className={styles["section"]}>
            <h3>Маршрут изучения</h3>
            <ol className={styles["orderedList"]}>
              {recommendation.learningPath.map((step, index) => <li key={`${recommendation.id}-path-${index}`}>{step}</li>)}
            </ol>
          </section>
        )}

        {selectedBooks.length > 0 && (
          <section className={styles["section"]}>
            <div className={styles["sectionHeader"]}>
              <h3>Обязательные книги</h3>
              <span>{approvedCount} в списке</span>
            </div>
            <div className={styles["books"]}>
              {selectedBooks.map(({ entry, book }) => (
                <button key={`${recommendation.id}-${book.id}`} type="button" className={`${styles["book"]} ${entry.aiStatus === "rejected" ? styles["bookRejected"] : ""}`} onClick={() => setReaderContext(book)}>
                  <div className={styles["bookTop"]}>
                    <span className={styles["bookPriority"]}>{entry.priority}</span>
                    <div>
                      <strong>{book.filename}</strong>
                      {(book.author || book.year || book.path) && <small>{[book.author, book.year, book.path].filter(Boolean).join(" · ")}</small>}
                    </div>
                  </div>
                  {entry.section && <div className={styles["badge"]}>{entry.section}</div>}
                  {entry.why && <p><b>Почему выбрана:</b> {entry.why}</p>}
                  {entry.useFor && <p><b>Как использовать:</b> {entry.useFor}</p>}
                  {entry.checkYourself && <p><b>Проверка:</b> {entry.checkYourself}</p>}
                  {entry.keyQuestions.length > 0 && (
                    <ul>
                      {entry.keyQuestions.map((question, index) => <li key={`${book.id}-q-${index}`}>{question}</li>)}
                    </ul>
                  )}
                  {entry.aiStatus && (
                    <div className={`${styles["aiVerdict"]} ${entry.aiStatus === "approved" ? styles["approved"] : entry.aiStatus === "rejected" ? styles["rejected"] : ""}`}>
                      {entry.aiStatus === "approved" ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
                      <span>{entry.aiReason || (entry.aiStatus === "pending" ? "AI анализирует книгу" : "AI проверил книгу")}</span>
                    </div>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}

        {(recommendation.practiceTasks.length > 0 || recommendation.selfCheck.length > 0) && (
          <section className={styles["twoColumn"]}>
            {recommendation.practiceTasks.length > 0 && (
              <div>
                <h3>Практика</h3>
                <ul>{recommendation.practiceTasks.map((task, index) => <li key={`${recommendation.id}-task-${index}`}>{task}</li>)}</ul>
              </div>
            )}
            {recommendation.selfCheck.length > 0 && (
              <div>
                <h3>Самопроверка</h3>
                <ul>{recommendation.selfCheck.map((check, index) => <li key={`${recommendation.id}-check-${index}`}>{check}</li>)}</ul>
              </div>
            )}
          </section>
        )}

        <div className={styles["studyPlanPanel"]}>
          <div>
            <h3>{recommendation.studyPlan?.title || "План изучения"}</h3>
            <p>{recommendation.studyPlan?.duration || "Составьте план по найденным книгам: порядок, упражнения и критерии проверки."}</p>
          </div>
          <button onClick={() => generateStudyPlan(recommendation)} disabled={planningId !== null}>
            <ListChecks size={16} /> {planningId === recommendation.id ? "Составляю..." : recommendation.studyPlan ? "Пересобрать план" : "Составить план"}
          </button>
        </div>

        {recommendation.studyPlan && (
          <section className={styles["section"]}>
            <div className={styles["planPhases"]}>
              {recommendation.studyPlan.phases.map((phase, index) => (
                <div key={`${recommendation.id}-phase-${index}`} className={styles["phase"]}>
                  <h4>{phase.title}</h4>
                  {phase.duration && <span>{phase.duration}</span>}
                  {phase.goal && <p>{phase.goal}</p>}
                  {phase.bookIds.length > 0 && <small>{phase.bookIds.map(id => booksById.get(id)?.filename).filter(Boolean).join(" · ")}</small>}
                  {phase.tasks.length > 0 && <ul>{phase.tasks.map((task, taskIndex) => <li key={`${index}-task-${taskIndex}`}>{task}</li>)}</ul>}
                  {phase.selfCheck.length > 0 && <ul>{phase.selfCheck.map((check, checkIndex) => <li key={`${index}-self-${checkIndex}`}>{check}</li>)}</ul>}
                </div>
              ))}
            </div>
            {(recommendation.studyPlan.rules.length > 0 || recommendation.studyPlan.checkpoints.length > 0) && (
              <div className={styles["twoColumn"]}>
                <div><h3>Правила работы</h3><ul>{recommendation.studyPlan.rules.map((rule, index) => <li key={`rule-${index}`}>{rule}</li>)}</ul></div>
                <div><h3>Контрольные точки</h3><ul>{recommendation.studyPlan.checkpoints.map((checkpoint, index) => <li key={`checkpoint-${index}`}>{checkpoint}</li>)}</ul></div>
              </div>
            )}
          </section>
        )}
      </article>
    );
  };

  return (
    <div className={styles["container"]}>
      {mobileMenuOpen && <div className={styles["overlay"]} onClick={() => setMobileMenuOpen(false)} />}
      <Sidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)} activePage="aiAnalytics" />

      <main className={`${styles["main"]} ${sidebarCollapsed ? styles["mainExpanded"] : ""}`}>
        <header className={styles["header"]}>
          <button className={styles["hamburger"]} onClick={() => setMobileMenuOpen(true)} aria-label="Открыть меню"><Menu size={24} /></button>
          <div className={styles["title"]}><Sparkles size={20} /><span>AI-аналитика и рекомендации</span></div>
          {/* Показывается только при нескольких дисках: с одним выбирать нечего. */}
          {disks.length > 1 && (
            <label className={styles["diskPicker"]}>
              <HardDrive size={16} />
              <select
                className={styles["diskSelect"]}
                value={selectedDisk}
                onChange={e => setSelectedDisk(e.target.value)}
                aria-label="Диск"
              >
                {disks.map(disk => (
                  <option key={disk.id} value={disk.id}>{disk.name}</option>
                ))}
              </select>
            </label>
          )}
        </header>

        <div className={styles["content"]}>
          {!selectedRecommendation && (
            <>
              <section className={styles["compose"]}>
                <div>
                  <h2>Новая must-have подборка</h2>
                  <p>AI смотрит индексированную библиотеку, выбирает обязательные книги и объясняет порядок изучения.</p>
                </div>
                <div className={styles["controls"]}>
                  <input value={topic} onChange={e => setTopic(e.target.value)} onKeyDown={e => { if (e.key === "Enter") generateRecommendation(); }} placeholder="Например: системный дизайн, переговоры, маркетинг B2B" />
                  <label className={styles["countField"]} title={`Сколько книг в подборке (${MIN_COLLECTION_BOOK_COUNT}–${MAX_COLLECTION_BOOK_COUNT})`}>
                    <span>книг</span>
                    <input
                      type="number"
                      min={MIN_COLLECTION_BOOK_COUNT}
                      max={MAX_COLLECTION_BOOK_COUNT}
                      value={bookCount}
                      onChange={e => setBookCount(e.target.value)}
                      onKeyDown={e => { if (e.key === "Enter") generateRecommendation(); }}
                    />
                  </label>
                  <button onClick={() => generateRecommendation()} disabled={generatingId !== null}>
                    <Sparkles size={16} /> {generatingId === "new" ? "Анализ..." : "Сделать подборку"}
                  </button>
                  <button onClick={() => setPromptSettingsOpen(true)} title="Настройки промтов" style={{ flexShrink: 0 }}>
                    <Menu size={16} /> Промты
                  </button>
                </div>
              </section>
              {renderSearchDiagnostics()}
            </>
          )}

          {error && <div className={styles["error"]}>{error}</div>}

          {loading ? (
            <div className={styles["empty"]}>Загрузка...</div>
          ) : selectedRecommendation ? (
            renderRecommendationDetail(selectedRecommendation)
          ) : recommendations.length === 0 ? (
            <div className={styles["empty"]}>
              <Sparkles size={48} opacity={0.3} />
              <p>Сохранённых рекомендаций пока нет</p>
              <Link href="/books" className={styles["backLink"]}><BookOpen size={16} /> Открыть библиотеку</Link>
            </div>
          ) : (
            <>
              {recommendationRatingsSummary && recommendationRatingsSummary.totalRatings > 0 && (
                <div className={styles["diagnosticStats"]} style={{ marginBottom: "12px" }}>
                  <strong>Оценки подборок</strong>
                  <span>всего {recommendationRatingsSummary.totalRatings}</span>
                  <span>👍 {recommendationRatingsSummary.helpfulCount}</span>
                  <span>≈ {recommendationRatingsSummary.partialCount}</span>
                  <span>👎 {recommendationRatingsSummary.notHelpfulCount}</span>
                  {recommendationRatingsSummary.averageScore !== null && <span>средний балл {recommendationRatingsSummary.averageScore.toFixed(2)}</span>}
                </div>
              )}
              <div className={styles["compactGrid"]}>
                {recommendations.map(renderCompactCard)}
              </div>
            </>
          )}
        </div>
      </main>

      {pickerFor && (
        <div className={styles["modalOverlay"]} onClick={() => setPickerFor(null)}>
          <div className={styles["filePicker"]} onClick={e => e.stopPropagation()}>
            <div className={styles["filePickerHeader"]}>
              <div>
                <h2>Добавить книгу в подборку</h2>
                <p>{pickerFor.title || pickerFor.topic}</p>
              </div>
              <button className={styles["iconBtn"]} onClick={() => setPickerFor(null)} aria-label="Закрыть"><X size={18} /></button>
            </div>
            <div className={styles["filePickerToolbar"]}>
              <button className={styles["pathButton"]} onClick={() => setPickerPath(parentPath(pickerPath))} disabled={pickerPath === "/" || Boolean(pickerSearch.trim())}>
                <ChevronRight size={16} /> Назад
              </button>
              <div className={styles["currentPath"]}>{pickerSearch.trim() ? "Поиск по диску" : pickerPath}</div>
              <div className={styles["pickerSearch"]}><Search size={16} /><input value={pickerSearch} onChange={e => setPickerSearch(e.target.value)} placeholder="Найти книгу" /></div>
            </div>
            <div className={styles["fileList"]}>
              {pickerItems.map(item => {
                if (item.type === "folder") {
                  const name = item.name || item.filename || "Папка";
                  return (
                    <button key={`folder-${item.id}-${name}`} className={styles["fileRow"]} onClick={() => setPickerPath(joinPath(item.path, name))}>
                      <Folder size={18} /><span>{name}</span><small>{joinPath(item.path, name)}</small>
                    </button>
                  );
                }
                if (!isBook(item)) return null;
                const alreadyAdded = pickerFor.books.some(book => book.bookId === item.id);
                const reviewing = reviewingBookKey === `${pickerFor.id}:${item.id}`;
                return (
                  <button key={`file-${item.id}`} className={styles["fileRow"]} disabled={alreadyAdded || reviewingBookKey !== null} onClick={() => reviewUserBook(pickerFor, item)}>
                    <BookOpen size={18} />
                    <span>{item.filename}</span>
                    <small>{[item.author, item.year, item.path, item.size ? formatSize(item.size) : ""].filter(Boolean).join(" · ")}</small>
                    <em>{alreadyAdded ? "уже в подборке" : reviewing ? "AI анализирует..." : "добавить"}</em>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {readerContext && <BookReaderModal book={readerContext} onClose={() => setReaderContext(null)} />}
      {promptSettingsOpen && <PromptSettingsModal onClose={() => setPromptSettingsOpen(false)} />}

      <nav className={styles["mobileBottomNav"]}>
        <Link href="/" className={styles["mobileNavItem"]}><HardDrive size={22} /><span>Диск</span></Link>
        <Link href="/books" className={styles["mobileNavItem"]}><BookOpen size={22} /><span>Библиотека</span></Link>
        <Link href="/books/analytics" className={`${styles["mobileNavItem"]} ${styles["mobileNavActive"]}`}><Sparkles size={22} /><span>AI</span></Link>
      </nav>
    </div>
  );
}
