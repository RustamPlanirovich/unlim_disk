"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, HardDrive, Library, Menu, Sparkles } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import BookReaderModal from "@/components/books/BookReaderModal";
import { useRequireSection } from "@/hooks/useSectionAccess";
import type { BookItem } from "@/lib/books/types";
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
}

function formatDate(value: number) {
  if (!value) return "";
  return new Date(value).toLocaleString([], { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * Reading view of the collections an admin generates on /books/analytics.
 *
 * Everything that costs money or changes the index — generating, refreshing,
 * adding books, prompts, the search index panel — lives on the admin page and
 * behind admin-only endpoints. This page only reads /api/books/collections.
 */
export default function BookCollectionsPage() {
  const { can: canSection } = useRequireSection("books");

  const [collections, setCollections] = useState<Collection[]>([]);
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

  const fetchCollections = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/books/collections");
      const data = await res.json().catch(() => ({})) as { collections?: Collection[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? "Не удалось загрузить подборки");
      setCollections(Array.isArray(data.collections) ? data.collections : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось загрузить подборки");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchCollections(); }, [fetchCollections]);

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
          {error && <div className={styles["error"]}>{error}</div>}

          {loading ? (
            <div className={styles["empty"]}>Загрузка...</div>
          ) : selected ? (
            renderDetail(selected)
          ) : collections.length === 0 ? (
            <div className={styles["empty"]}>
              <Sparkles size={48} opacity={0.3} />
              <p>Подборок пока нет</p>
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
