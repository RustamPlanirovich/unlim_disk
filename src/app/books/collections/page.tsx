"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, HardDrive, Library, Menu, Sparkles } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import BookReaderModal from "@/components/books/BookReaderModal";
import { useRequireSection } from "@/hooks/useSectionAccess";
import type { BookItem } from "@/lib/books/types";
import {
  DEFAULT_COLLECTION_BOOK_COUNT,
  MAX_COLLECTION_BOOK_COUNT,
  MIN_COLLECTION_BOOK_COUNT,
  normalizeCollectionBookCount,
} from "@/lib/books/collectionLimits";
// The admin analytics screen and this one are the same visual language, so the
// stylesheet stays in one place rather than being copied per role.
import styles from "../analytics/page.module.css";

interface CollectionBook {
  bookId: number;
  priority: number;
  section?: string;
  why?: string;
  useFor?: string;
  checkYourself?: string;
  keyQuestions: string[];
  book: BookItem;
}

interface CollectionPhase {
  title: string;
  duration?: string;
  goal?: string;
  bookIds: number[];
  tasks: string[];
  selfCheck: string[];
}

interface Collection {
  id: string;
  /** Диск, на котором лежит подборка и её книги. */
  groupId?: string;
  title: string;
  topic: string;
  pitch?: string;
  answer?: string;
  mustHaveRationale?: string;
  reasons: string[];
  learningPath: string[];
  practiceTasks: string[];
  selfCheck: string[];
  books: CollectionBook[];
  studyPlan?: {
    title?: string;
    duration?: string;
    phases: CollectionPhase[];
    rules: string[];
    checkpoints: string[];
  };
  createdAt: number;
  updatedAt: number;
  own: boolean;
}

interface CollectionQuota {
  limit: number;
  used: number;
  remaining: number;
  periodStart: number;
  resetsAt: number;
}

interface CollectionsResponse {
  collections?: Collection[];
  /** Диски, по которым собран список; нужны для подписи, а не для фильтра. */
  disks?: Array<{ id: string; name: string }>;
  /** Absent for admins: they generate collections on the analytics screen. */
  quota?: CollectionQuota | null;
  error?: string;
}

function formatDate(value: number) {
  if (!value) return "";
  return new Date(value).toLocaleString([], { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatResetDate(value: number) {
  if (!value) return "";
  return new Date(value).toLocaleDateString("ru-RU", { day: "2-digit", month: "long" });
}

/**
 * The user's collections screen: the shared ones an admin generates on
 * /books/analytics, plus the ones the user asks for here.
 *
 * Everything else that costs money or changes the index — refreshing, adding
 * books by hand, prompts, the search index panel — stays on the admin page
 * behind admin-only endpoints. This page talks only to /api/books/collections,
 * which meters creation against the monthly quota from settings.
 */
export default function BookCollectionsPage() {
  const { can: canSection } = useRequireSection("books");

  const [collections, setCollections] = useState<Collection[]>([]);
  const [disks, setDisks] = useState<Array<{ id: string; name: string }>>([]);
  const [quota, setQuota] = useState<CollectionQuota | null>(null);
  const [topic, setTopic] = useState("");
  const [bookCount, setBookCount] = useState(String(DEFAULT_COLLECTION_BOOK_COUNT));
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [readerContext, setReaderContext] = useState<BookItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const selected = useMemo(
    () => collections.find(collection => collection.id === selectedId) || null,
    [collections, selectedId]
  );

  // No quota object means an admin: they are not metered here.
  const canCreate = quota === null || quota.limit > 0;
  const quotaExhausted = quota !== null && quota.remaining <= 0;

  const fetchCollections = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/books/collections");
      const data = await res.json().catch(() => ({})) as CollectionsResponse;
      if (!res.ok) throw new Error(data.error ?? "Не удалось загрузить подборки");
      setCollections(Array.isArray(data.collections) ? data.collections : []);
      setDisks(Array.isArray(data.disks) ? data.disks : []);
      setQuota(data.quota ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить подборки");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchCollections(); }, [fetchCollections]);

  const createCollection = async () => {
    const nextTopic = topic.trim();
    if (nextTopic.length < 2 || creating || quotaExhausted) return;
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/books/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: nextTopic, bookCount: normalizeCollectionBookCount(bookCount) }),
      });
      const data = await res.json().catch(() => ({})) as { collection?: Collection; quota?: CollectionQuota | null; error?: string };
      // A refused request still reports the quota, so the counter stays honest.
      if (data.quota !== undefined) setQuota(data.quota ?? null);
      if (!res.ok || !data.collection) throw new Error(data.error ?? "Не удалось создать подборку");
      setCollections(prev => [data.collection as Collection, ...prev.filter(item => item.id !== data.collection!.id)]);
      setTopic("");
      setSelectedId(data.collection.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось создать подборку");
    } finally {
      setCreating(false);
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (readerContext) setReaderContext(null);
      else if (selectedId) setSelectedId(null);
      else if (mobileMenuOpen) setMobileMenuOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [readerContext, selectedId, mobileMenuOpen]);

  const renderCard = (collection: Collection) => {
    const previewText = collection.answer || collection.pitch || collection.mustHaveRationale || "Откройте подборку, чтобы посмотреть детали.";
    return (
      <article
        key={collection.id}
        className={styles["compactCard"]}
        role="button"
        tabIndex={0}
        onClick={() => setSelectedId(collection.id)}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setSelectedId(collection.id);
          }
        }}
      >
        <div className={styles["compactTop"]}>
          <div className={styles["compactIcon"]}><Sparkles size={18} /></div>
          <div className={styles["compactTitle"]}>
            <h2>{collection.title}</h2>
            <span>{collection.topic}</span>
          </div>
        </div>
        <p className={styles["compactText"]}>{previewText}</p>
        <div className={styles["compactStats"]}>
          <span>{collection.books.length} книг</span>
          {/* Диск — только когда их несколько, как и на карточке книги. */}
          {disks.length > 1 && collection.groupId && (
            <span>{disks.find(disk => disk.id === collection.groupId)?.name ?? collection.groupId}</span>
          )}
          {collection.own && <span>моя подборка</span>}
          {collection.studyPlan && <span>план изучения</span>}
        </div>
        <div className={styles["compactBooks"]}>
          {collection.books.slice(0, 3).map(entry => (
            <span key={`${collection.id}-preview-${entry.bookId}`}>{entry.book.filename}</span>
          ))}
        </div>
        <div className={styles["compactFooter"]}>
          <small>обновлено {formatDate(collection.updatedAt)}</small>
        </div>
      </article>
    );
  };

  const renderDetail = (collection: Collection) => {
    const booksById = new Map(collection.books.map(entry => [entry.bookId, entry.book]));
    return (
      <article className={styles["detailPage"]}>
        <div className={styles["detailToolbar"]}>
          <button className={styles["backButton"]} onClick={() => setSelectedId(null)}>
            <ArrowLeft size={17} /> К подборкам
          </button>
        </div>

        <div className={styles["detailHero"]}>
          <div>
            <h1>{collection.title}</h1>
            <div className={styles["meta"]}>{collection.topic} · обновлено {formatDate(collection.updatedAt)}</div>
          </div>
          <div className={styles["detailCounters"]}>
            <span>{collection.books.length} книг</span>
            {collection.studyPlan && <span>план изучения</span>}
          </div>
        </div>

        <div className={styles["summaryGrid"]}>
          {(collection.answer || collection.pitch) && (
            <div className={styles["summaryBlock"]}>
              <span>Короткий ответ</span>
              <p>{collection.answer || collection.pitch}</p>
            </div>
          )}
          {collection.mustHaveRationale && (
            <div className={styles["summaryBlock"]}>
              <span>Почему это must-have</span>
              <p>{collection.mustHaveRationale}</p>
            </div>
          )}
        </div>

        {collection.learningPath.length > 0 && (
          <section className={styles["section"]}>
            <h3>Маршрут изучения</h3>
            <ol className={styles["orderedList"]}>
              {collection.learningPath.map((step, index) => <li key={`${collection.id}-path-${index}`}>{step}</li>)}
            </ol>
          </section>
        )}

        <section className={styles["section"]}>
          <div className={styles["sectionHeader"]}>
            <h3>Книги подборки</h3>
            <span>{collection.books.length} в списке</span>
          </div>
          <div className={styles["books"]}>
            {collection.books.map((entry, index) => (
              <button
                key={`${collection.id}-${entry.bookId}`}
                type="button"
                className={styles["book"]}
                onClick={() => setReaderContext(entry.book)}
              >
                <div className={styles["bookTop"]}>
                  <span className={styles["bookPriority"]}>{index + 1}</span>
                  <div>
                    <strong>{entry.book.filename}</strong>
                    {(entry.book.author || entry.book.year) && (
                      <small>{[entry.book.author, entry.book.year].filter(Boolean).join(" · ")}</small>
                    )}
                  </div>
                </div>
                {entry.section && <div className={styles["badge"]}>{entry.section}</div>}
                {entry.why && <p><b>Почему выбрана:</b> {entry.why}</p>}
                {entry.useFor && <p><b>Как использовать:</b> {entry.useFor}</p>}
                {entry.checkYourself && <p><b>Проверка:</b> {entry.checkYourself}</p>}
                {entry.keyQuestions.length > 0 && (
                  <ul>
                    {entry.keyQuestions.map((question, questionIndex) => (
                      <li key={`${entry.bookId}-q-${questionIndex}`}>{question}</li>
                    ))}
                  </ul>
                )}
              </button>
            ))}
          </div>
        </section>

        {(collection.practiceTasks.length > 0 || collection.selfCheck.length > 0) && (
          <section className={styles["twoColumn"]}>
            {collection.practiceTasks.length > 0 && (
              <div>
                <h3>Практика</h3>
                <ul>{collection.practiceTasks.map((task, index) => <li key={`${collection.id}-task-${index}`}>{task}</li>)}</ul>
              </div>
            )}
            {collection.selfCheck.length > 0 && (
              <div>
                <h3>Самопроверка</h3>
                <ul>{collection.selfCheck.map((check, index) => <li key={`${collection.id}-check-${index}`}>{check}</li>)}</ul>
              </div>
            )}
          </section>
        )}

        {collection.studyPlan && (
          <section className={styles["section"]}>
            <div className={styles["sectionHeader"]}>
              <h3>{collection.studyPlan.title || "План изучения"}</h3>
              {collection.studyPlan.duration && <span>{collection.studyPlan.duration}</span>}
            </div>
            <div className={styles["planPhases"]}>
              {collection.studyPlan.phases.map((phase, index) => (
                <div key={`${collection.id}-phase-${index}`} className={styles["phase"]}>
                  <h4>{phase.title}</h4>
                  {phase.duration && <span>{phase.duration}</span>}
                  {phase.goal && <p>{phase.goal}</p>}
                  {phase.bookIds.length > 0 && (
                    <small>{phase.bookIds.map(id => booksById.get(id)?.filename).filter(Boolean).join(" · ")}</small>
                  )}
                  {phase.tasks.length > 0 && <ul>{phase.tasks.map((task, taskIndex) => <li key={`${index}-task-${taskIndex}`}>{task}</li>)}</ul>}
                  {phase.selfCheck.length > 0 && <ul>{phase.selfCheck.map((check, checkIndex) => <li key={`${index}-self-${checkIndex}`}>{check}</li>)}</ul>}
                </div>
              ))}
            </div>
            {(collection.studyPlan.rules.length > 0 || collection.studyPlan.checkpoints.length > 0) && (
              <div className={styles["twoColumn"]}>
                {collection.studyPlan.rules.length > 0 && (
                  <div><h3>Правила работы</h3><ul>{collection.studyPlan.rules.map((rule, index) => <li key={`rule-${index}`}>{rule}</li>)}</ul></div>
                )}
                {collection.studyPlan.checkpoints.length > 0 && (
                  <div><h3>Контрольные точки</h3><ul>{collection.studyPlan.checkpoints.map((checkpoint, index) => <li key={`checkpoint-${index}`}>{checkpoint}</li>)}</ul></div>
                )}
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
      <Sidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)} activePage="collections" />

      <main className={`${styles["main"]} ${sidebarCollapsed ? styles["mainExpanded"] : ""}`}>
        <header className={styles["header"]}>
          <button className={styles["hamburger"]} onClick={() => setMobileMenuOpen(true)} aria-label="Открыть меню"><Menu size={24} /></button>
          <div className={styles["title"]}><Library size={20} /><span>Подборки книг</span></div>
        </header>

        <div className={styles["content"]}>
          {!selected && canCreate && (
            <section className={styles["compose"]}>
              <div>
                <h2>Своя подборка</h2>
                <p>Опишите тему — AI пройдёт по библиотеке, выберет релевантные книги и объяснит порядок изучения.</p>
              </div>
              <div className={styles["controls"]}>
                <input
                  value={topic}
                  onChange={e => setTopic(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") createCollection(); }}
                  placeholder="Например: переговоры с заказчиком, архитектура сервисов"
                  disabled={creating || quotaExhausted}
                />
                <label className={styles["countField"]} title={`Сколько книг в подборке (${MIN_COLLECTION_BOOK_COUNT}–${MAX_COLLECTION_BOOK_COUNT})`}>
                  <span>книг</span>
                  <input
                    type="number"
                    min={MIN_COLLECTION_BOOK_COUNT}
                    max={MAX_COLLECTION_BOOK_COUNT}
                    value={bookCount}
                    onChange={e => setBookCount(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") createCollection(); }}
                    disabled={creating || quotaExhausted}
                  />
                </label>
                <button onClick={createCollection} disabled={creating || quotaExhausted || topic.trim().length < 2}>
                  <Sparkles size={16} /> {creating ? "Подбираем..." : "Собрать подборку"}
                </button>
              </div>
              {quota && (
                <p className={styles["quotaNote"]}>
                  {quotaExhausted
                    ? `Лимит на этот месяц исчерпан: ${quota.used} из ${quota.limit}. Новые подборки — с ${formatResetDate(quota.resetsAt)}.`
                    : `Осталось подборок в этом месяце: ${quota.remaining} из ${quota.limit}. Если подходящих книг меньше, чем заказано, AI соберёт столько, сколько есть.`}
                </p>
              )}
            </section>
          )}

          {!selected && quota !== null && quota.limit === 0 && (
            <p className={styles["quotaNote"]}>Создание своих подборок отключено администратором.</p>
          )}

          {error && <div className={styles["error"]}>{error}</div>}

          {loading ? (
            <div className={styles["empty"]}>Загрузка...</div>
          ) : selected ? (
            renderDetail(selected)
          ) : collections.length === 0 ? (
            <div className={styles["empty"]}>
              <Sparkles size={48} opacity={0.3} />
              <p>{canCreate ? "Подборок пока нет — опишите тему выше" : "Подборок пока нет"}</p>
              <Link href="/books" className={styles["backLink"]}><BookOpen size={16} /> Открыть библиотеку</Link>
            </div>
          ) : (
            <div className={styles["compactGrid"]}>
              {collections.map(renderCard)}
            </div>
          )}
        </div>
      </main>

      {readerContext && <BookReaderModal book={readerContext} onClose={() => setReaderContext(null)} />}

      <nav className={styles["mobileBottomNav"]}>
        {canSection("drive") && <Link href="/" className={styles["mobileNavItem"]}><HardDrive size={22} /><span>Диск</span></Link>}
        <Link href="/books" className={styles["mobileNavItem"]}><BookOpen size={22} /><span>Библиотека</span></Link>
        <Link href="/books/collections" className={`${styles["mobileNavItem"]} ${styles["mobileNavActive"]}`}><Library size={22} /><span>Подборки</span></Link>
      </nav>
    </div>
  );
}
