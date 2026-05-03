"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BookOpen, HardDrive, Menu, RefreshCw, Sparkles } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import type { BookItem } from "@/lib/books/types";
import styles from "./page.module.css";

interface SavedBookRecommendation {
  id: string;
  topic: string;
  title?: string;
  pitch?: string;
  bookIds: number[];
  reasons: string[];
  createdAt: number;
  updatedAt: number;
  sourceBookCount: number;
}

export default function BookAnalyticsPage() {
  const [books, setBooks] = useState<BookItem[]>([]);
  const [recommendations, setRecommendations] = useState<SavedBookRecommendation[]>([]);
  const [topic, setTopic] = useState("маркетинг и переговоры");
  const [loading, setLoading] = useState(true);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [indexRes, recommendationsRes] = await Promise.all([
        fetch("/api/disk-index"),
        fetch("/api/books/recommendations"),
      ]);
      const index = await indexRes.json();
      const recommendationData = await recommendationsRes.json();
      const allItems: BookItem[] = Object.values(index.items as Record<string, BookItem[]>).flat();
      setBooks(allItems.filter(item => item.type === "file"));
      setRecommendations(recommendationData.recommendations || []);
    } catch {
      setError("Не удалось загрузить аналитику");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  const generateRecommendation = async (existing?: SavedBookRecommendation) => {
    const nextTopic = (existing?.topic || topic).trim();
    if (!nextTopic || generatingId) return;
    setGeneratingId(existing?.id || "new");
    setError("");
    try {
      const res = await fetch("/api/books/recommendations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: existing?.id, topic: nextTopic, limit: 240 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось сделать подборку");
      setRecommendations(prev => [data, ...prev.filter(item => item.id !== data.id)]);
      if (!existing) setTopic(nextTopic);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сделать подборку");
    } finally {
      setGeneratingId(null);
    }
  };

  const formatDate = (value: number) => {
    if (!value) return "";
    return new Date(value).toLocaleString([], { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  };

  return (
    <div className={styles["container"]}>
      {mobileMenuOpen && <div className={styles["overlay"]} onClick={() => setMobileMenuOpen(false)} />}
      <Sidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} mobileOpen={mobileMenuOpen} onMobileClose={() => setMobileMenuOpen(false)} activePage="aiAnalytics" />

      <main className={`${styles["main"]} ${sidebarCollapsed ? styles["mainExpanded"] : ""}`}>
        <header className={styles["header"]}>
          <button className={styles["hamburger"]} onClick={() => setMobileMenuOpen(true)}><Menu size={24} /></button>
          <div className={styles["title"]}><Sparkles size={20} /><span>AI-аналитика и рекомендации</span></div>
        </header>

        <div className={styles["content"]}>
          <section className={styles["compose"]}>
            <div>
              <h2>Новая подборка</h2>
              <p>Рекомендации сохраняются и могут быть обновлены после добавления новых книг.</p>
            </div>
            <div className={styles["controls"]}>
              <input value={topic} onChange={e => setTopic(e.target.value)} onKeyDown={e => { if (e.key === "Enter") generateRecommendation(); }} placeholder="Тема подборки" />
              <button onClick={() => generateRecommendation()} disabled={generatingId !== null}>
                <Sparkles size={16} /> {generatingId === "new" ? "Анализ..." : "Сделать подборку"}
              </button>
            </div>
          </section>

          {error && <div className={styles["error"]}>{error}</div>}

          {loading ? (
            <div className={styles["empty"]}>Загрузка...</div>
          ) : recommendations.length === 0 ? (
            <div className={styles["empty"]}>
              <Sparkles size={48} opacity={0.3} />
              <p>Сохранённых рекомендаций пока нет</p>
              <Link href="/books" className={styles["backLink"]}><BookOpen size={16} /> Открыть библиотеку</Link>
            </div>
          ) : (
            <div className={styles["grid"]}>
              {recommendations.map(recommendation => {
                const recommendedBooks = recommendation.bookIds.map(id => booksById.get(id)).filter((book): book is BookItem => Boolean(book));
                return (
                  <article key={recommendation.id} className={styles["card"]}>
                    <div className={styles["cardHeader"]}>
                      <div>
                        <h2>{recommendation.title || "Подборка книг"}</h2>
                        <div className={styles["meta"]}>
                          {recommendation.topic} · обновлено {formatDate(recommendation.updatedAt)} · книг в базе: {recommendation.sourceBookCount}
                        </div>
                      </div>
                      <button className={styles["iconBtn"]} onClick={() => generateRecommendation(recommendation)} disabled={generatingId !== null} title="Обновить подборку">
                        <RefreshCw size={16} className={generatingId === recommendation.id ? styles["spin"] : ""} />
                      </button>
                    </div>
                    {recommendation.pitch && <p className={styles["pitch"]}>{recommendation.pitch}</p>}
                    {recommendedBooks.length > 0 && (
                      <div className={styles["books"]}>
                        {recommendedBooks.map(book => (
                          <Link key={book.id} href={`/api/stream?id=${book.id}`} className={styles["book"]}>
                            <span>{book.filename}</span>
                            {(book.author || book.year) && <small>{[book.author, book.year].filter(Boolean).join(" · ")}</small>}
                          </Link>
                        ))}
                      </div>
                    )}
                    {recommendation.reasons.length > 0 && (
                      <ul className={styles["reasons"]}>
                        {recommendation.reasons.slice(0, 5).map((reason, index) => <li key={`${recommendation.id}-${index}`}>{reason}</li>)}
                      </ul>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      <nav className={styles["mobileBottomNav"]}>
        <Link href="/" className={styles["mobileNavItem"]}><HardDrive size={22} /><span>Диск</span></Link>
        <Link href="/books" className={styles["mobileNavItem"]}><BookOpen size={22} /><span>Библиотека</span></Link>
        <Link href="/books/analytics" className={`${styles["mobileNavItem"]} ${styles["mobileNavActive"]}`}><Sparkles size={22} /><span>AI</span></Link>
      </nav>
    </div>
  );
}
