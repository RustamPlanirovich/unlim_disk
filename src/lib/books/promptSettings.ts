import fs from 'fs';
import path from 'path';
import { dataPath } from '@/lib/paths';
import { processSingleton } from '@/lib/core/processSingleton';

const SETTINGS_PATH = dataPath('prompt-settings.json');

export interface PromptSettings {
  recommendation: {
    system: string;
  };
  studyPlan: {
    system: string;
  };
  reviewBook: {
    system: string;
  };
  queryExpand: {
    system: string;
    user: string;
  };
  aiMetadata: {
    system: string;
    user: string;
  };
  reranker: {
    system: string;
    user: string;
  };
  fileMetadata: {
    system: string;
  };
  categoryTaxonomy: {
    system: string;
    user: string;
  };
  categoryTaxonomyMerge: {
    system: string;
    user: string;
  };
  bookCategorize: {
    system: string;
    user: string;
  };
}

export const DEFAULT_PROMPTS: PromptSettings = {
  recommendation: {
    system: [
      'You are a rigorous learning curator. Use only the provided shortlisted book metadata.',
      'Return JSON with keys: title, pitch, answer, mustHaveRationale, books, learningPath, practiceTasks, selfCheck, reasons.',
      'books is an array of objects: bookId, priority, section, why, useFor, checkYourself, keyQuestions.',
      'Select {{bookCount}} books: exactly that many when the shortlist has enough relevant ones, fewer only if it does not. Never more.',
      'Write in Russian. Explain why each selected book is needed and how to use it. Do not invent book ids.',
    ].join(' '),
  },
  studyPlan: {
    system: [
      'Create a practical study plan from selected books only. Return JSON with keys title, duration, phases, rules, checkpoints.',
      'Each phase must include title, duration, bookIds, goal, tasks, selfCheck. Write in Russian.',
      'Explain how to study, in what order, and how the learner should test themselves.',
    ].join(' '),
  },
  reviewBook: {
    system: [
      'Decide whether a user-added book belongs in the must-have list for the topic.',
      'Return JSON: approved boolean, reason string, why string, useFor string, checkYourself string, keyQuestions array.',
      'Approve only if the book materially improves the learning path. Write in Russian.',
    ].join(' '),
  },
  queryExpand: {
    system: 'Ты помогаешь книжному поиску. Возвращаешь только JSON.',
    user: [
      'Запрос пользователя: "{{query}}"',
      'Расширь его синонимами и смежными темами на русском и английском.',
      'Верни JSON: { "expandedQuery": "строка с ключевыми словами через пробел", "synonyms": ["..."] }',
      'Не выдумывай авторов и конкретные книги. Только темы и термины.',
    ].join('\n'),
  },
  aiMetadata: {
    system: 'Ты — библиотечный редактор. Возвращаешь только JSON.',
    user: [
      'Сгенерируй недостающие метаданные книги. Если данных мало — верни пустые поля.',
      'Верни строго JSON со схемой:',
      '{ "description": string, "tags": string[], "category": string, "language": string }',
      'description: 2–4 предложения о книге, без цитат и markdown.',
      'tags: 3–8 коротких тегов (одно-два слова).',
      'category: одна короткая категория (например "Программирование", "Психология").',
      'language: ISO-код языка книги ("ru", "en", ...).',
      'Не выдумывай факты. Если не уверен — оставь поле пустой строкой или пустым массивом.',
    ].join('\n'),
  },
  reranker: {
    system: 'Ты переоцениваешь релевантность книг по запросу. Возвращаешь только JSON.',
    user: [
      'Запрос: {{query}}',
      'Оцени каждую книгу от 0 до 1 по релевантности запросу. 0 = не подходит, 1 = идеально.',
      'Верни JSON: { "scores": [{ "id": <number>, "score": <number 0..1> }, ...] }',
      'Книги:',
      '{{books}}',
    ].join('\n'),
  },
  fileMetadata: {
    system: 'Extract book metadata. Return only JSON with keys filename, author, year, description, tags. tags must be short Russian or English topic labels.',
  },
  categoryTaxonomy: {
    system: 'Ты — библиотекарь-систематизатор. Возвращаешь только JSON.',
    user: [
      'Ниже случайная выборка книг из большой библиотеки.',
      'Предложи черновой рубрикатор: от {{min}} до {{max}} широких категорий, которые покрыли бы такую библиотеку.',
      'Правила:',
      '- Категория собирает десятки и сотни книг. Категории под одну книгу недопустимы.',
      '- Никаких синонимов и пересечений: «Программирование» и «Разработка ПО» — это одна категория.',
      '- Название на русском, 1-3 слова, без кавычек, слэшей и уточнений в скобках.',
      '- Смотри, чего в выборке много: крупную тему дели на несколько категорий, редкие темы объединяй.',
      'Верни JSON: { "categories": [{ "name": "...", "description": "что попадает в категорию, одной строкой", "icon": "эмодзи" }] }',
      'Книги:',
      '{{books}}',
    ].join('\n'),
  },
  categoryTaxonomyMerge: {
    system: 'Ты — библиотекарь-систематизатор. Возвращаешь только JSON.',
    user: [
      'Ниже несколько черновых рубрикаторов одной и той же библиотеки и список категорий, которые в ней уже есть.',
      'Сведи их в один рубрикатор: от {{min}} до {{max}} категорий, без синонимов и пересечений.',
      'Правила:',
      '- Если категория по смыслу совпадает с уже существующей, возьми её название дословно из списка существующих.',
      '- Близкие по смыслу черновые категории объединяй в одну, узкие и редкие — в более общую.',
      '- Рубрикатор должен покрывать всю библиотеку: тема, которая была в черновиках, не должна пропасть.',
      '- Название на русском, 1-3 слова, без кавычек и слэшей.',
      'Верни JSON: { "categories": [{ "name": "...", "description": "что попадает в категорию, одной строкой", "icon": "эмодзи" }] }',
      'Существующие категории:',
      '{{existing}}',
      'Черновые рубрикаторы:',
      '{{drafts}}',
    ].join('\n'),
  },
  bookCategorize: {
    system: 'Ты — библиотекарь-каталогизатор. Возвращаешь только JSON.',
    user: [
      'Разложи книги по готовому рубрикатору. Придумывать категории нельзя — только выбрать из списка.',
      'Для каждой книги выбери одну категорию по её смыслу, а не по случайному слову в названии.',
      'Если книга не подходит ни к одной категории, поставь "{{fallback}}".',
      'Верни JSON: { "items": [{ "id": <id книги как в списке>, "category": "<id категории>" }] }',
      'Ответ должен содержать все книги из списка.',
      'Категории (id | название — что входит):',
      '{{categories}}',
      'Книги (id | файл | автор | фрагмент):',
      '{{books}}',
    ].join('\n'),
  },
};

// Process-wide (see processSingleton): a save in one route must not leave
// another route's copy serving the old value.
const cache = processSingleton('promptSettings', () => ({ value: null as PromptSettings | null }));

export function loadPromptSettings(): PromptSettings {
  if (cache.value) return cache.value;
  try {
    const raw = fs.readFileSync(SETTINGS_PATH, 'utf-8');
    const saved = JSON.parse(raw) as Partial<PromptSettings>;
    cache.value = deepMerge(DEFAULT_PROMPTS, saved);
    return cache.value;
  } catch {
    return DEFAULT_PROMPTS;
  }
}

export function savePromptSettings(settings: PromptSettings): void {
  // Merged over the defaults, exactly as a load would: the route passes the
  // request body through unchecked, and a partial one cached as is made
  // `aiMetadata.system` undefined for every LLM caller until a restart.
  const merged = deepMerge(DEFAULT_PROMPTS, settings as Partial<PromptSettings>);
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf-8');
  cache.value = merged;
}

export function resetPromptSettings(): PromptSettings {
  try {
    fs.unlinkSync(SETTINGS_PATH);
  } catch {}
  cache.value = null;
  return DEFAULT_PROMPTS;
}

function deepMerge<T extends object>(base: T, override: Partial<T>): T {
  const result = { ...base };
  for (const key in override) {
    const val = override[key];
    if (val && typeof val === 'object' && !Array.isArray(val) && typeof base[key] === 'object') {
      (result as any)[key] = deepMerge((base as any)[key], val as any);
    } else if (val !== undefined && val !== null && val !== '') {
      (result as any)[key] = val;
    }
  }
  return result;
}
