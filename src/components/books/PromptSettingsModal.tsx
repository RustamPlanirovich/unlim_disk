"use client";

import { useCallback, useEffect, useState } from "react";
import { X, RotateCcw, Save, ChevronDown, ChevronRight } from "lucide-react";
import styles from "./PromptSettingsModal.module.css";

interface PromptSettings {
  recommendation: { system: string };
  studyPlan: { system: string };
  reviewBook: { system: string };
  queryExpand: { system: string; user: string };
  aiMetadata: { system: string; user: string };
  reranker: { system: string; user: string };
  fileMetadata: { system: string };
  categoryTaxonomy: { system: string; user: string };
  categoryTaxonomyMerge: { system: string; user: string };
  bookCategorize: { system: string; user: string };
}

interface Props {
  onClose: () => void;
}

const SECTIONS = [
  {
    key: "recommendation",
    label: "Подборка книг",
    description: "Главный промт — AI выбирает книги по запросу пользователя. {{bookCount}} заменяется на запрошенное число книг",
    fields: [{ key: "system", label: "System prompt" }],
  },
  {
    key: "studyPlan",
    label: "Учебный план",
    description: "AI составляет план изучения на основе выбранных книг",
    fields: [{ key: "system", label: "System prompt" }],
  },
  {
    key: "reviewBook",
    label: "Оценка книги пользователя",
    description: "AI решает, стоит ли добавить книгу в обязательный список",
    fields: [{ key: "system", label: "System prompt" }],
  },
  {
    key: "queryExpand",
    label: "Расширение запроса",
    description: "AI расширяет поисковый запрос синонимами и смежными темами. В шаблоне user: {{query}} будет заменён на запрос",
    fields: [
      { key: "system", label: "System prompt" },
      { key: "user", label: "User prompt (шаблон)" },
    ],
  },
  {
    key: "aiMetadata",
    label: "AI метаданные книги",
    description: "AI генерирует описание, теги и категорию книги по её содержимому",
    fields: [
      { key: "system", label: "System prompt" },
      { key: "user", label: "User prompt (шаблон)" },
    ],
  },
  {
    key: "reranker",
    label: "Реранкинг результатов",
    description: "AI переоценивает релевантность книг. В шаблоне user: {{query}} и {{books}} будут заменены",
    fields: [
      { key: "system", label: "System prompt" },
      { key: "user", label: "User prompt (шаблон)" },
    ],
  },
  {
    key: "fileMetadata",
    label: "Метаданные из файла",
    description: "AI извлекает метаданные из содержимого загруженного файла книги",
    fields: [{ key: "system", label: "System prompt" }],
  },
  {
    key: "categoryTaxonomy",
    label: "Рубрикатор: черновик",
    description: "AI предлагает список категорий по случайной выборке книг. В шаблоне user: {{books}}, {{min}}, {{max}}",
    fields: [
      { key: "system", label: "System prompt" },
      { key: "user", label: "User prompt (шаблон)" },
    ],
  },
  {
    key: "categoryTaxonomyMerge",
    label: "Рубрикатор: сведение",
    description: "AI сводит черновые списки в один рубрикатор. В шаблоне user: {{drafts}}, {{existing}}, {{min}}, {{max}}",
    fields: [
      { key: "system", label: "System prompt" },
      { key: "user", label: "User prompt (шаблон)" },
    ],
  },
  {
    key: "bookCategorize",
    label: "Раскладка по категориям",
    description: "AI выбирает категорию для пачки книг из готового рубрикатора. В шаблоне user: {{categories}}, {{books}}, {{fallback}}",
    fields: [
      { key: "system", label: "System prompt" },
      { key: "user", label: "User prompt (шаблон)" },
    ],
  },
] as const;

export default function PromptSettingsModal({ onClose }: Props) {
  const [settings, setSettings] = useState<PromptSettings | null>(null);
  const [defaults, setDefaults] = useState<PromptSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [expanded, setExpanded] = useState<string>("recommendation");

  useEffect(() => {
    fetch("/api/books/prompt-settings")
      .then(res => res.json())
      .then(data => {
        setSettings(data.settings);
        setDefaults(data.defaults);
      })
      .catch(() => setError("Не удалось загрузить настройки"))
      .finally(() => setLoading(false));
  }, []);

  const handleChange = useCallback((section: string, field: string, value: string) => {
    setSettings(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        [section]: { ...(prev as any)[section], [field]: value },
      };
    });
    setSaved(false);
  }, []);

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/books/prompt-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Ошибка сохранения");
      setSettings(data.settings);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сохранения");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!confirm("Сбросить все промты к значениям по умолчанию?")) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/books/prompt-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Ошибка сброса");
      setSettings(data.settings);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сброса");
    } finally {
      setSaving(false);
    }
  };

  const handleResetField = (section: string, field: string) => {
    if (!defaults) return;
    const defaultValue = (defaults as any)[section]?.[field];
    if (defaultValue !== undefined) {
      handleChange(section, field, defaultValue);
    }
  };

  return (
    <div className={styles["overlay"]} onClick={onClose}>
      <div className={styles["modal"]} onClick={e => e.stopPropagation()}>
        <div className={styles["header"]}>
          <div>
            <h2 className={styles["title"]}>Настройки промтов</h2>
            <p className={styles["subtitle"]}>Кастомизация системных промтов для всех AI-функций</p>
          </div>
          <button className={styles["closeBtn"]} onClick={onClose} aria-label="Закрыть"><X size={18} /></button>
        </div>

        {loading && <div className={styles["loading"]}>Загрузка...</div>}
        {error && <div className={styles["errorBanner"]}>{error}</div>}

        {settings && (
          <div className={styles["body"]}>
            {SECTIONS.map(section => {
              const isOpen = expanded === section.key;
              return (
                <div key={section.key} className={styles["section"]}>
                  <button
                    className={styles["sectionHeader"]}
                    onClick={() => setExpanded(isOpen ? "" : section.key)}
                  >
                    <span className={styles["sectionToggle"]}>
                      {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </span>
                    <span className={styles["sectionLabel"]}>{section.label}</span>
                    <span className={styles["sectionDesc"]}>{section.description}</span>
                  </button>

                  {isOpen && (
                    <div className={styles["fields"]}>
                      {section.fields.map(field => {
                        const value = (settings as any)[section.key]?.[field.key] ?? "";
                        const defaultValue = (defaults as any)?.[section.key]?.[field.key] ?? "";
                        const isModified = value !== defaultValue;
                        return (
                          <div key={field.key} className={styles["field"]}>
                            <div className={styles["fieldHeader"]}>
                              <label className={styles["fieldLabel"]}>
                                {field.label}
                                {isModified && <span className={styles["modifiedBadge"]}>изменён</span>}
                              </label>
                              {isModified && (
                                <button
                                  className={styles["resetFieldBtn"]}
                                  onClick={() => handleResetField(section.key, field.key)}
                                  title="Сбросить к умолчанию"
                                >
                                  <RotateCcw size={13} /> сбросить
                                </button>
                              )}
                            </div>
                            <textarea
                              className={styles["textarea"]}
                              value={value}
                              onChange={e => handleChange(section.key, field.key, e.target.value)}
                              rows={field.key === "user" ? 8 : 5}
                              spellCheck={false}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className={styles["footer"]}>
          <button className={styles["resetBtn"]} onClick={handleReset} disabled={saving}>
            <RotateCcw size={15} /> Сбросить всё
          </button>
          <div className={styles["footerRight"]}>
            {saved && <span className={styles["savedMsg"]}>Сохранено</span>}
            <button className={styles["saveBtn"]} onClick={handleSave} disabled={saving || loading}>
              <Save size={15} /> {saving ? "Сохранение..." : "Сохранить"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
