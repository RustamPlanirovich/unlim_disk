"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
  Folder,
  HardDrive,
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
import type { BookItem } from "@/lib/books/types";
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
  averageSearchLatencyMs: number | null;
  p95SearchLatencyMs: number | null;
  searchLatencySamples: number;
  lastRebuildAt: number | null;
}

interface SearchIndexWorkerStatus {
  running: boolean;
  paused: boolean;
  processing: boolean;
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
  if (typeof raw.pitch === "string") normalized.pitch = raw.pitch;
  if (typeof raw.answer === "string") normalized.answer = raw.answer;
  if (typeof raw.mustHaveRationale === "string") normalized.mustHaveRationale = raw.mustHaveRationale;
  if (raw.studyPlan) normalized.studyPlan = raw.studyPlan;
  if (raw.retrievalDiagnostics) normalized.retrievalDiagnostics = raw.retrievalDiagnostics;
  return normalized;
}

export default function BookAnalyticsPage() {
  const [diskItems, setDiskItems] = useState<DiskItem[]>([]);
  const [books, setBooks] = useState<BookItem[]>([]);
  const [recommendations, setRecommendations] = useState<SavedBookRecommendation[]>([]);
  const [topic, setTopic] = useState("маркетинг и переговоры");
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
  const [indexBusy, setIndexBusy] = useState(false);
  const [diagnosticQuery, setDiagnosticQuery] = useState("маркетинг");
  const [diagnosticResults, setDiagnosticResults] = useState<SearchDiagnosticResult[]>([]);
  const [diagnosticLoading, setDiagnosticLoading] = useState(false);
  const [workerStatus, setWorkerStatus] = useState<SearchIndexWorkerStatus | null>(null);
  const [indexAction, setIndexAction] = useState<string | null>(null);
  const [evalSet, setEvalSet] = useState<SearchEvalSetSummary | null>(null);
  const [evalResult, setEvalResult] = useState<SearchEvalRunResult | null>(null);
  const [evalBusy, setEvalBusy] = useState(false);
  const [error, setError] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);
  const selectedRecommendation = useMemo(
    () => recommendations.find(recommendation => recommendation.id === selectedRecommendationId) || null,
    [recommendations, selectedRecommendationId]
  );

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

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [indexRes, recommendationsRes] = await Promise.all([
        fetch("/api/disk-index"),
        fetch("/api/books/recommendations"),
      ]);
      if (!indexRes.ok || !recommendationsRes.ok) throw new Error("Не удалось загрузить данные");
      const index = await indexRes.json();
      const recommendationData = await recommendationsRes.json();
      const allItems: DiskItem[] = Object.values(index.items as Record<string, DiskItem[]>).flat();
      const allBooks = allItems.filter(isBook);
      setDiskItems(allItems);
      setBooks(allBooks);
      setRecommendations((recommendationData.recommendations || []).map(normalizeRecommendation));
      refreshIndexStats();
    } catch {
      setError("Не удалось загрузить аналитику");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (readerContext) setReaderContext(null);
      else if (pickerFor) setPickerFor(null);
      else if (selectedRecommendationId) setSelectedRecommendationId(null);
      else if (mobileMenuOpen) setMobileMenuOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [readerContext, pickerFor, selectedRecommendationId, mobileMenuOpen]);

  const saveRecommendation = (next: SavedBookRecommendation) => {
    const normalized = normalizeRecommendation(next);
    setRecommendations(prev => [normalized, ...prev.filter(item => item.id !== normalized.id)]);
    if (pickerFor?.id === normalized.id) setPickerFor(normalized);
  };

  const refreshIndexStats = async () => {
    try {
      const res = await fetch("/api/books/search-index");
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setIndexStats(data.stats || null);
        setWorkerStatus(data.worker || null);
        setEvalSet(data.evalSet || null);
      }
    } catch {}
  };

  const runIndexAction = async (action: string, params = "") => {
    if (indexBusy || indexAction) return;
    setIndexBusy(true);
    setIndexAction(action);
    setError("");
    try {
      const res = await fetch(`/api/books/search-index?action=${action}${params}`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось выполнить действие с индексом");
      setIndexStats(data.stats || null);
      if (data.evalSet) setEvalSet(data.evalSet);
      if (data.worker) setWorkerStatus(data.worker);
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
      const res = await fetch("/api/books/search-index?action=save-eval-query", {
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
      const res = await fetch("/api/books/search-index?action=run-eval", { method: "POST" });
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
      const res = await fetch(`/api/books/search?q=${encodeURIComponent(query)}&limit=5`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось выполнить поиск");
      setDiagnosticResults(Array.isArray(data.results) ? data.results : []);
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
    setGeneratingId(existing?.id || "new");
    setError("");
    try {
      const res = await fetch("/api/books/recommendations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: existing?.id, topic: nextTopic }),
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
      const res = await fetch("/api/books/recommendations", {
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
      const res = await fetch("/api/books/recommendations", {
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
          <span>ошибки {indexStats.failedJobs}</span>
          <span>avg {formatLatency(indexStats.averageSearchLatencyMs)}</span>
          <span>p95 {formatLatency(indexStats.p95SearchLatencyMs)}</span>
          <span>замеров {indexStats.searchLatencySamples}</span>
          <span>rebuild {indexStats.lastRebuildAt ? formatDate(indexStats.lastRebuildAt) : "нет данных"}</span>
          {indexStats.activeEmbeddingModel && <span>model {indexStats.activeEmbeddingModel}</span>}
          {indexStats.staleEmbeddingRows > 0 && <span>stale embeddings {indexStats.staleEmbeddingRows}</span>}
          {evalSet && <span>eval {evalSet.evaluatedQueryCount}/{evalSet.queryCount}</span>}
          <span>{formatSize(indexStats.dbSizeBytes)}</span>
        </div>
      )}

      <div className={styles["qualityPanel"]}>
        <div className={styles["qualityStats"]}>
          <strong>Quality eval</strong>
          <span>{evalSet ? `${evalSet.queryCount} запросов · ${evalSet.expectedBookCount} эталонных книг` : "набор не создан"}</span>
          {evalResult && <em>recall@20 {formatRecall(evalResult.recallAt20)} · recall@50 {formatRecall(evalResult.recallAt50)} · без metadata top20 {evalResult.noMetadataTop20}</em>}
        </div>
        <div className={styles["workerActions"]}>
          <button className={styles["indexButton"]} onClick={saveDiagnosticAsEval} disabled={evalBusy || diagnosticResults.length === 0}>
            <CheckCircle2 size={16} /> Эталон
          </button>
          <button className={styles["indexButton"]} onClick={runQualityEval} disabled={evalBusy || !evalSet || evalSet.evaluatedQueryCount === 0}>
            <ListChecks size={16} /> {evalBusy ? "Считаю..." : "Eval"}
          </button>
        </div>
      </div>

      <div className={styles["workerPanel"]}>
        <div className={styles["workerStatus"]}>
          <strong>{workerStatus?.running ? workerStatus.paused ? "Worker на паузе" : workerStatus.processing ? "Worker обрабатывает" : "Worker запущен" : "Worker остановлен"}</strong>
          <span>
            {workerStatus?.lastTickAt ? `тик ${formatDate(workerStatus.lastTickAt)}` : "тик ещё не выполнялся"}
            {workerStatus ? ` · ok ${workerStatus.lastCompleted} · fail ${workerStatus.lastFailed}` : ""}
          </span>
          {workerStatus?.lastError && <em>{workerStatus.lastError}</em>}
        </div>
        <div className={styles["workerActions"]}>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("enqueue-embeddings", "&limit=1000")} disabled={indexBusy}>
            <Database size={16} /> Embeddings
          </button>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("enqueue-extract-text", "&limit=200")} disabled={indexBusy}>
            <FileText size={16} /> Extract
          </button>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("cleanup-embeddings")} disabled={indexBusy || !indexStats?.staleEmbeddingRows}>
            <Trash2 size={16} /> Cleanup
          </button>
          <button className={styles["indexButton"]} onClick={() => runIndexAction("export-db")} disabled={indexBusy}>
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
      </div>

      <div className={styles["diagnosticSearch"]}>
        <div className={styles["diagnosticInput"]}>
          <Search size={16} />
          <input value={diagnosticQuery} onChange={e => setDiagnosticQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") runDiagnosticSearch(); }} placeholder="Тестовый поиск" />
        </div>
        <button className={styles["indexButton"]} onClick={runDiagnosticSearch} disabled={diagnosticLoading}>
          <Search size={16} /> {diagnosticLoading ? "Поиск..." : "Найти"}
        </button>
      </div>

      {diagnosticResults.length > 0 && (
        <div className={styles["diagnosticResults"]}>
          {diagnosticResults.map(result => (
            <div key={result.id} className={styles["diagnosticResult"]}>
              <strong>{result.filename}</strong>
              <span>{[result.author, result.year, result.path].filter(Boolean).join(" · ")}</span>
              <small>{result.combinedScore.toFixed(3)} · kw {result.keywordScore.toFixed(3)} · sem {result.semanticScore.toFixed(3)}</small>
            </div>
          ))}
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
                  <button onClick={() => generateRecommendation()} disabled={generatingId !== null}>
                    <Sparkles size={16} /> {generatingId === "new" ? "Анализ..." : "Сделать подборку"}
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
            <div className={styles["compactGrid"]}>
              {recommendations.map(renderCompactCard)}
            </div>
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

      <nav className={styles["mobileBottomNav"]}>
        <Link href="/" className={styles["mobileNavItem"]}><HardDrive size={22} /><span>Диск</span></Link>
        <Link href="/books" className={styles["mobileNavItem"]}><BookOpen size={22} /><span>Библиотека</span></Link>
        <Link href="/books/analytics" className={`${styles["mobileNavItem"]} ${styles["mobileNavActive"]}`}><Sparkles size={22} /><span>AI</span></Link>
      </nav>
    </div>
  );
}
