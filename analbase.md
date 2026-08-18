# План реализации книжного поиска: SQLite FTS5 + embeddings

## Статус реализации

Обновлено: 2026-05-05.

### Реализовано

- [x] Создана локальная SQLite-база `data/book-search.db`.
- [x] Добавлены таблицы `books`, `book_search_fts`, `book_embeddings`, `book_index_jobs`, `book_extracted_text`.
- [x] Добавлен `src/lib/books/searchDb.ts`.
- [x] Добавлен `src/lib/books/indexer.ts` с rebuild из `disk.db`.
- [x] Добавлено инкрементальное обновление индекса для upload/finalize, rename, move, metadata update, delete, restore, purge и bulk rebuild/save paths.
- [x] Добавлен `src/lib/books/searchService.ts`.
- [x] Добавлен API `GET/POST /api/books/search`.
- [x] Добавлен API `GET /api/books/search-index`.
- [x] Добавлен API `POST /api/books/search-index?action=rebuild`.
- [x] Обычный поиск сделан read-only: full sync больше не выполняется на каждый search request.
- [x] AI-рекомендации подключены к `findRecommendationCandidates(topic, { limit: 80, candidateLimit: 500 })`.
- [x] Prompt для AI получает shortlist с `totalBookCount`, `candidateCount`, `retrieval`, `searchScore`, `matchReason`.
- [x] Добавлен `matchReason` в search results.
- [x] Добавлен hybrid scoring: keyword + semantic + metadata + exact boost + content score.
- [x] Добавлена простая дедупликация/rerank penalty для похожих названий.
- [x] Добавлен `src/lib/books/embeddingProvider.ts`.
- [x] Добавлен локальный fallback embeddings `BOOK_EMBEDDINGS_MODE=hash`.
- [x] Добавлен OpenAI-compatible remote embeddings provider через `BOOK_EMBEDDINGS_API_URL`, `BOOK_EMBEDDINGS_MODEL`, `BOOK_EMBEDDINGS_API_KEY`.
- [x] Добавлена очередь embedding jobs.
- [x] Добавлен `src/lib/books/indexWorker.ts` с `WorkerLease`, start/stop/pause/resume.
- [x] Добавлен автозапуск book index worker через `src/instrumentation.ts`; по умолчанию включён в production, переопределяется `BOOK_INDEX_WORKER_AUTOSTART=1|0`.
- [x] Добавлен extract-text job type и `src/lib/books/textExtractor.ts`.
- [x] Extracted text обновляет `book_extracted_text` и FTS.
- [x] Добавлена UI-диагностика на странице AI-аналитики: stats, rebuild, тестовый поиск.
- [x] Добавлены latency metrics для поиска: average и p95 по последним замерам.
- [x] Добавлены UI-кнопки управления worker: enqueue embeddings, enqueue extract-text, start/stop/pause/resume.
- [x] Добавлен quality/eval набор запросов с expected ids и расчёт recall@20/recall@50.
- [x] Добавлен cleanup старых embeddings при смене активной модели embeddings.
- [x] Добавлено сохранение retrieval diagnostics в рекомендации.
- [x] Улучшен semantic retrieval: query embedding cache, bounded topK/min-heap, отсечение нулевых cosine scores.
- [x] Добавлен локальный export policy для `book-search.db`: snapshot через SQLite backup API в `data/backups`, UI/API action `export-db`.
- [x] Улучшен extracted text для PDF/DJVU: PDF text layer через `pdfjs-dist`, DjVu `TXTa/TXTz` text layer, увеличенный sample для структурированных форматов.
- [x] Добавлен batch embedding API (OpenAI-compatible) и параллельная обработка extract-text jobs (`BOOK_EXTRACT_TEXT_CONCURRENCY`, `BOOK_EMBEDDINGS_BATCH_SIZE`, `BOOK_INDEX_WORKER_BATCH`).
- [x] UI на `/books/analytics`: кнопки Embeddings/Extract ставят до 100000 jobs, автоматически стартуют worker, страница обновляет stats каждые 3 сек пока есть очередь.
- [x] Добавлено время последнего rebuild в stats/UI диагностики.
- [x] `data/book-search.db` и SQLite WAL/SHM runtime-файлы добавлены в `.gitignore`.
- [x] `npx tsc --noEmit` проходит.
- [x] `npm run lint` больше не падает из-за typed ESLint rules без parserOptions.

### Частично реализовано

- [x] Semantic search: storage, provider, очередь и cosine search есть; добавлен batch-режим (OpenAI text-embedding-3-small, `BOOK_EMBEDDINGS_BATCH_SIZE=64`), worker batch расширен до 128. Запуск массового прогона — кнопка Embeddings на `/books/analytics` (ставит до 100000 jobs, автостарт worker, live stats каждые 3 сек).
- [x] Extracted text: каркас и jobs есть; параллельная обработка (`BOOK_EXTRACT_TEXT_CONCURRENCY=4`), запуск из UI кнопкой Extract на `/books/analytics` (до 100000 jobs, автостарт worker, live прогресс).
- [x] Фоновый worker: есть singleton worker с lease, API управления, UI-кнопки и production/autoconfig автозапуск.
- [x] Диагностика: есть stats, DB size, queue counts, average/p95 latency, worker status, test search, quality eval и время последнего rebuild.

### Осталось

- [x] Исправить ESLint-конфигурацию: сейчас `npm run lint` падает из-за typed rule без parserOptions type information.
- [x] Добавить quality/eval набор запросов и считать recall@20/recall@50.
- [x] Добавить latency metrics: average search latency и p95.
- [x] Добавить UI-кнопки управления worker: enqueue embeddings, enqueue extract-text, start/stop/pause/resume.
- [x] Добавить cleanup старых embeddings при смене модели.
- [x] Решить стратегию автозапуска worker.
- [x] Улучшить semantic retrieval: query embedding cache, min-heap/topK для больших объемов, более аккуратная нормализация vector search.
- [x] Улучшить extracted text для PDF/DJVU, сейчас для них только грубый printable fallback.
- [x] Добавить сохранение retrieval diagnostics в рекомендации.
- [x] Добавить backup/export policy для `book-search.db`.

## Цель

Построить локальную систему поиска и AI-подбора, которая сможет работать с библиотекой 100000+ книг и учитывать всю базу без передачи полного списка книг в LLM. Это касается страницы "AI-аналитика".

Ключевая идея:

1. Все книги индексируются в локальной SQLite-базе.
2. Быстрый полнотекстовый поиск работает через SQLite FTS5.
3. Семантический поиск работает через отдельную таблицу embeddings.
4. AI получает не всю базу, а уже найденный и отсортированный shortlist кандидатов.

## Проблема текущего подхода

Сейчас AI-подборка опирается на ограниченный список книг из disk-index. Это не масштабируется:

- 100000 книг нельзя положить в один prompt.
- У части книг пока нет автора, тегов, описания и года.
- Качество подбора зависит от полноты метаданных.
- Ручное добавление и AI-анализ должны работать по всей базе, а не по первым N элементам.

Новая система должна отделить:

- хранение файлов;
- метаданные книг;
- полнотекстовый индекс;
- embeddings;
- retrieval pipeline;
- финальное AI-объяснение и учебный план.

## Архитектура

```text
Telegram / disk.db
       |
       v
BookSearch indexing worker
       |
       v
SQLite search database
       |
       +-- books
       +-- book_search_fts
       +-- book_embeddings
       +-- book_index_jobs
       +-- book_extracted_text
       |
       v
BookSearchService
       |
       +-- keyword search
       +-- semantic search
       +-- metadata filters
       +-- score merge
       +-- rerank
       |
       v
AI recommendations API
       |
       v
LLM получает top 30-80 кандидатов, а не 100000 книг
```

## Основные модули

### 1. `src/lib/books/searchDb.ts`

Отвечает за отдельную SQLite-базу книжного поиска.

Рекомендуемый файл:

```text
data/book-search.db
```

Функции:

- открыть соединение;
- создать таблицы;
- выполнить миграции;
- upsert книги;
- удалить книгу;
- обновить FTS;
- обновить embedding;
- читать кандидатов.

### 2. `src/lib/books/indexer.ts`

Фоновая индексация книг.

Функции:

- синхронизация из текущего `disk.db`;
- добавление новых книг после upload/finalize;
- постановка задач на извлечение текста;
- постановка задач на embeddings;
- пересборка индекса.

### 3. `src/lib/books/searchService.ts`

Главный retrieval layer.

Функции:

- `searchBooks(query, options)`;
- `findRecommendationCandidates(topic, options)`;
- гибридное объединение keyword + semantic;
- scoring;
- deduplication;
- reranking.

### 4. `src/lib/books/embeddingProvider.ts`

Абстракция над моделью embeddings.

На старте можно поддержать:

- remote embeddings API;
- локальный fallback без embeddings;
- очередь на пересоздание embeddings при смене модели.

Важно хранить `model`, `dimensions`, `contentHash`.

### 5. `src/app/api/books/search/route.ts`

API для обычного поиска книг.

Используется страницей библиотеки и отладкой качества.

### 6. `src/app/api/books/recommendations/route.ts`

Текущий API рекомендаций должен перестать читать первые N книг напрямую из `loadDiskIndex`.

Новая логика:

```text
topic -> BookSearchService.findRecommendationCandidates -> LLM -> saved recommendation
```

## Схема SQLite

### Таблица `books`

Главная нормализованная карточка книги.

```sql
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY,
  group_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  title TEXT,
  title_normalized TEXT,
  author TEXT,
  author_normalized TEXT,
  year TEXT,
  language TEXT,
  path TEXT NOT NULL,
  size INTEGER DEFAULT 0,
  mime_type TEXT NOT NULL,
  category TEXT,
  description TEXT,
  tags_json TEXT,
  cover_url TEXT,
  is_chunked INTEGER DEFAULT 0,
  chunk_ids_json TEXT,
  metadata_score REAL DEFAULT 0,
  content_score REAL DEFAULT 0,
  search_text_hash TEXT,
  embedding_hash TEXT,
  embedding_model TEXT,
  embedding_dimensions INTEGER,
  indexed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
```

Индексы:

```sql
CREATE INDEX IF NOT EXISTS idx_books_group_id ON books(group_id);
CREATE INDEX IF NOT EXISTS idx_books_path ON books(path);
CREATE INDEX IF NOT EXISTS idx_books_author ON books(author_normalized);
CREATE INDEX IF NOT EXISTS idx_books_year ON books(year);
CREATE INDEX IF NOT EXISTS idx_books_category ON books(category);
CREATE INDEX IF NOT EXISTS idx_books_deleted ON books(deleted_at);
CREATE INDEX IF NOT EXISTS idx_books_embedding_model ON books(embedding_model);
```

### Таблица `book_search_fts`

FTS5 индекс для полнотекстового поиска.

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS book_search_fts USING fts5(
  title,
  author,
  filename,
  description,
  tags,
  path,
  extracted_text,
  content='books',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
```

Содержимое:

- `title`: очищенное название;
- `author`: автор;
- `filename`: имя файла;
- `description`: описание;
- `tags`: теги через пробел;
- `path`: путь, так как папки часто несут смысл;
- `extracted_text`: короткий фрагмент текста, оглавление или аннотация.

### Таблица `book_embeddings`

Отдельная таблица векторов.

```sql
CREATE TABLE IF NOT EXISTS book_embeddings (
  book_id INTEGER NOT NULL,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector BLOB NOT NULL,
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (book_id, model),
  FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);
```

Формат `vector`:

- `Float32Array`;
- хранить как `Buffer`;
- при чтении преобразовывать обратно в `Float32Array`.

Для 100000 книг и 1536 dimensions:

```text
100000 * 1536 * 4 bytes ~= 614 MB
```

Это приемлемо, но нужно учитывать размер backup и скорость.

Если использовать 384/768 dimensions, база будет заметно меньше.

### Таблица `book_index_jobs`

Очередь фоновой обработки.

```sql
CREATE TABLE IF NOT EXISTS book_index_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 100,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  run_after INTEGER NOT NULL DEFAULT 0
);
```

Типы задач:

- `metadata`;
- `extract-text`;
- `embedding`;
- `fts-refresh`;
- `delete`.

Индексы:

```sql
CREATE INDEX IF NOT EXISTS idx_book_jobs_status ON book_index_jobs(status, priority, run_after);
CREATE INDEX IF NOT EXISTS idx_book_jobs_book_type ON book_index_jobs(book_id, type);
```

### Таблица `book_extracted_text`

Короткий текстовый слой для качества поиска.

```sql
CREATE TABLE IF NOT EXISTS book_extracted_text (
  book_id INTEGER PRIMARY KEY,
  toc TEXT,
  first_pages TEXT,
  metadata_raw TEXT,
  extracted_at INTEGER NOT NULL,
  extractor_version TEXT NOT NULL,
  FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);
```

Важно не хранить полные книги. Достаточно:

- оглавление;
- первые страницы;
- аннотацию;
- metadata из файла.

## Нормализация книги

Для каждой книги строится `searchDocument`.

```ts
interface BookSearchDocument {
  id: number;
  groupId: string;
  filename: string;
  title: string;
  author: string;
  year: string;
  language: string;
  path: string;
  category: string;
  description: string;
  tags: string[];
  extractedText: string;
  metadataScore: number;
}
```

Если метаданных нет:

- `title` извлекается из filename;
- `author` пробуется из filename/path;
- `description` пустой;
- `tags` пустые;
- `metadataScore` низкий.

Пример score:

```text
filename exists: +0.10
title extracted: +0.20
author exists: +0.20
description exists: +0.25
tags exist: +0.15
year exists: +0.05
extracted text exists: +0.20
```

Значение обрезать до `1.0`.

## Embedding content

Embedding нужно строить не по одному полю, а по компактному документу:

```text
Название: ...
Автор: ...
Год: ...
Категория: ...
Теги: ...
Описание: ...
Оглавление: ...
Фрагмент: ...
Путь: ...
```

Ограничение:

- не больше 4000-8000 символов на книгу;
- filename и title всегда включать;
- description/tags важнее extracted text;
- extracted text обрезать последним.

`contentHash` строить по этому документу. Если hash не изменился, embedding не пересоздавать.

## Поисковый pipeline

### Вход

```ts
interface BookSearchQuery {
  query: string;
  groupId?: string;
  limit?: number;
  candidateLimit?: number;
  filters?: {
    author?: string;
    category?: string;
    yearFrom?: number;
    yearTo?: number;
    language?: string;
    onlyWithDescription?: boolean;
    onlyWithEmbeddings?: boolean;
  };
}
```

### Этап 1. Query understanding

Минимальная версия без LLM:

- trim;
- lowercase;
- убрать лишнюю пунктуацию;
- выделить quoted phrases;
- выделить очевидные годы;
- выделить author-like фрагменты, если пользователь пишет `author:`.

Позже можно добавить LLM-query parser:

```text
Запрос: "хочу изучить B2B маркетинг и переговоры"
Темы: ["B2B marketing", "sales", "negotiation"]
Типы книг: ["strategy", "practice", "case studies"]
Уровень: beginner/intermediate
```

### Этап 2. Keyword search через FTS5

Пример:

```sql
SELECT
  b.*,
  bm25(book_search_fts, 5.0, 3.0, 2.0, 1.5, 2.5, 0.5, 1.0) AS bm25_score
FROM book_search_fts
JOIN books b ON b.id = book_search_fts.rowid
WHERE book_search_fts MATCH ?
  AND b.deleted_at IS NULL
ORDER BY bm25_score
LIMIT ?;
```

Вес колонок:

- title: высокий;
- author: высокий;
- filename: высокий;
- tags: высокий;
- description: средний;
- extracted_text: низкий;
- path: низкий/средний.

FTS5 `bm25` меньше означает лучше, поэтому при объединении нормализовать:

```text
keywordScore = 1 / (1 + max(0, bm25Score))
```

### Этап 3. Semantic search через embeddings

1. Создать embedding запроса.
2. Пройти по embeddings нужной группы.
3. Посчитать cosine similarity.
4. Взять top K.

На первом этапе можно считать в Node.js:

```text
100000 * 768 float операций приемлемо для локального поиска,
если не делать это слишком часто и кешировать query embedding.
```

Позже можно оптимизировать:

- sqlite-vec;
- sqlite-vss;
- HNSW индекс отдельной библиотекой;
- prefilter по категории/языку/группе.

### Этап 4. Merge

Объединить кандидатов по `bookId`.

```text
combinedScore =
  keywordScore * 0.45 +
  semanticScore * 0.35 +
  metadataScore * 0.10 +
  exactBoost * 0.07 +
  freshnessOrQualityBoost * 0.03
```

Если embeddings нет:

```text
combinedScore =
  keywordScore * 0.75 +
  metadataScore * 0.15 +
  exactBoost * 0.10
```

### Этап 5. Rerank

Rerank нужен для top 200-500, не для всей базы.

Первая версия без отдельной модели:

- exact title match boost;
- author match boost;
- tag match boost;
- description match boost;
- penalty за пустые metadata;
- penalty за слишком похожие дубли;
- diversity boost по авторам/категориям.

Позже:

- LLM rerank top 100;
- cross-encoder reranker;
- локальная модель rerank.

### Этап 6. Result shaping

Для обычного поиска вернуть top 20-100.

Для AI-подборки вернуть больше:

```text
top 80 candidates:
  25 keyword-heavy
  25 semantic-heavy
  15 high metadata quality
  15 diversity/fallback
```

Это снижает риск, что хороший кандидат потеряется из-за неполных метаданных.

## Интеграция с AI-рекомендациями

Текущий prompt должен получать не `databaseBookCount + books`, а:

```json
{
  "topic": "...",
  "totalBookCount": 123456,
  "candidateCount": 80,
  "retrieval": {
    "keywordQuery": "...",
    "semanticEnabled": true,
    "filters": {}
  },
  "books": [
    {
      "id": 1,
      "filename": "...",
      "title": "...",
      "author": "...",
      "year": "...",
      "path": "...",
      "description": "...",
      "tags": [],
      "searchScore": 0.92,
      "matchReason": "title/tag/semantic"
    }
  ]
}
```

LLM задача:

- не искать книги;
- выбрать must-have из кандидатов;
- объяснить порядок изучения;
- признать неопределенность, если данных мало;
- не придумывать id.

## Стратегия для неполных метаданных

Система должна работать в 3 режимах качества.

### Уровень 1. Только filename/path

Работает:

- поиск по названию;
- поиск по автору, если автор есть в имени файла;
- поиск по папкам.

Ограничения:

- слабый semantic search;
- AI объясняет менее уверенно.

### Уровень 2. Metadata заполнены

Работает:

- title;
- author;
- year;
- tags;
- description;
- category.

Это основной целевой уровень.

### Уровень 3. Extracted text + embeddings

Работает:

- смысловой поиск;
- подбор по теме;
- подбор книг, где тема есть внутри, но не в названии.

## Очередь индексирования

### После загрузки книги

```text
upload/finalize
  -> add/update disk index
  -> upsert books
  -> enqueue fts-refresh high priority
  -> enqueue metadata medium priority
  -> enqueue extract-text low priority
  -> enqueue embedding low priority
```

Пользователь должен видеть книгу сразу, даже если embeddings ещё нет.

### Фоновый worker

Периодически:

1. Берет `pending` job.
2. Помечает `running`.
3. Выполняет.
4. Помечает `done`.
5. При ошибке увеличивает `attempts`.
6. Использует exponential backoff.

Ограничения:

- не запускать тяжелую обработку во время upload;
- ограничить параллелизм;
- позволить паузу из UI;
- логировать прогресс.

## Миграция с текущего состояния

### Шаг 1. Создать search DB

Статус: [x] реализовано.

Добавлено:

```text
src/lib/books/searchDb.ts
data/book-search.db
```

Созданы таблицы:

- [x] `books`;
- [x] `book_search_fts`;
- [x] `book_embeddings`;
- [x] `book_index_jobs`;
- [x] `book_extracted_text`.

### Шаг 2. Синхронизация из disk index

Статус: [x] реализовано.

Команда/API:

```text
POST /api/books/search-index?action=rebuild
```

Она:

- [x] читает текущую группу из `disk.db`;
- [x] фильтрует книги;
- [x] upsert в `books`;
- [x] пересобирает FTS;
- [x] умеет ставить задачи embedding для книг без embedding через `embeddings=1` / `enqueue-embeddings`.

### Шаг 3. Инкрементальное обновление

Статус: [x] базово реализовано.

В местах изменения файлов:

- [x] upload;
- [x] finalize chunked upload;
- [x] rename;
- [x] move;
- [x] metadata update;
- [x] delete;
- [x] restore;
- [x] purge;
- [x] bulk rebuild/save disk index.

Добавить вызовы:

```ts
syncBookSearchIndexForItem(groupId, item)
removeBookSearchIndexItem(groupId, id)
```

Фактическая реализация использует:

```ts
syncBookSearchIndexForIds(groupId, ids)
removeBookSearchIndexItems(groupId, ids)
```

### Шаг 4. API обычного поиска

Статус: [x] реализовано.

Добавить:

```text
GET /api/books/search?q=...&limit=...
```

Сейчас API поддерживает FTS5, фильтры, hybrid scores и `matchReason`.

### Шаг 5. Semantic embeddings

Статус: [x] реализовано в базовой версии.

Добавить:

- [x] provider;
- [x] генерацию embedding для книги через job;
- [x] генерацию embedding для query;
- [x] cosine search;
- [x] кеш query embeddings.

Примечание: массовая генерация реальных embeddings ещё не выполнялась. Есть `BOOK_EMBEDDINGS_MODE=hash` и remote provider через env.

### Шаг 6. Hybrid search

Статус: [x] реализовано в базовой версии.

`BookSearchService` должен возвращать:

```ts
interface BookSearchResult {
  book: BookSearchDocument;
  keywordScore?: number;
  semanticScore?: number;
  metadataScore: number;
  combinedScore: number;
  matchReason: string[];
}
```

### Шаг 7. Подключить AI-рекомендации

Статус: [x] реализовано.

Заменить текущий `loadBooksForAi()` на:

```ts
findRecommendationCandidates(topic, {
  limit: 80,
  candidateLimit: 500,
})
```

### Шаг 8. UI для диагностики

Статус: [x] реализовано.

Добавить внутренний экран или секцию:

- [x] сколько книг в индексе;
- [x] сколько с embeddings;
- [x] сколько с описанием;
- [x] сколько с extracted text;
- [x] сколько задач в очереди;
- [x] время последнего rebuild;
- [x] тестовый поиск.

## Качество и метрики

Нужно замерять не только скорость, но и качество.

### Технические метрики

- total books;
- books with FTS;
- books with embeddings;
- average search latency;
- p95 search latency;
- embedding queue size;
- failed jobs;
- DB size.

### Метрики качества

Для набора тестовых запросов хранить ожидаемые книги:

```text
"переговоры" -> expected ids
"b2b маркетинг" -> expected ids
"системный дизайн" -> expected ids
"python async" -> expected ids
```

Считать:

- recall@20;
- recall@50;
- manual rating;
- сколько результатов без metadata попало в top.

## Производительность

### FTS5

Для 100000 книг FTS5 должен быть быстрым, если:

- не хранить огромные тексты целиком;
- держать extracted_text коротким;
- использовать индексы по group/category/year;
- ограничивать limit.

### Embeddings

Первая версия:

- читать vectors из SQLite;
- считать cosine в Node.js;
- top K через min-heap.

Оптимизация позже:

- хранить vectors memory-mapped;
- sqlite-vec;
- sqlite-vss;
- отдельный ANN индекс.

### Prompt size

В AI prompt отправлять:

- top 30-80 книг;
- короткие поля;
- описание обрезать до 700-1000 символов;
- tags до 12;
- extracted_text не отправлять, кроме необходимости.

## Риски

### Риск 1. Embeddings станут слишком большими

Решение:

- выбрать модель с 384/768 dimensions;
- хранить только один активный embedding model;
- старые embeddings удалять после смены модели.

### Риск 2. Неполные metadata дадут плохой semantic search

Решение:

- FTS по filename/path остается обязательным;
- metadataScore не должен полностью подавлять книги без описания;
- добавлять extracted text постепенно.

### Риск 3. Долгая первичная индексация

Решение:

- сначала FTS по filename/path;
- embeddings в фоне;
- прогресс в UI;
- возможность паузы.

### Риск 4. AI переоценивает случайные совпадения

Решение:

- передавать `matchReason`;
- просить AI указывать уверенность;
- требовать использовать только ids из candidates;
- сохранять retrieval diagnostics.

## Минимальный MVP

1. [x] Создать `book-search.db`.
2. [x] Таблица `books`.
3. [x] FTS5 таблица.
4. [x] Rebuild из текущего disk-index.
5. [x] API `/api/books/search`.
6. [x] `BookSearchService.searchBooks()` keyword search.
7. [x] Подключить AI-рекомендации к top 80 retrieval candidates.

Это уже уберет лимит первых N книг и позволит учитывать 100000+ книг по keyword/metadata.

## MVP+ semantic

1. [x] Добавить `book_embeddings`.
2. [x] Добавить embedding provider.
3. [x] Добавить очередь `embedding`.
4. [x] Генерировать embeddings по search document.
5. [x] Добавить cosine search.
6. [x] Объединить FTS + vector.
7. [x] Добавить diagnostics.

Примечание: MVP+ semantic реализован технически, но требует массового прогона embeddings и оценки качества.

## Дальнейшее развитие

- [x] Автоизвлечение metadata из EPUB/PDF/FB2 (job-type `extract-metadata`, парсит OPF, PDF Info dict, FB2 `<title-info>`; заполняет только пустые поля).
- [x] Автогенерация тегов и описаний через LLM (job-type `ai-metadata`, требует `OPENROUTER_API_KEY`; legacy-fallback `DEEPSEEK_API_KEY`).
- [x] LLM-query parser: rule-based (`author:`, `year:1990-2000`, `lang:ru`, `"phrase"`) всегда, опциональное расширение через LLM для длинных запросов.
- [x] Reranker: LLM rerank top-50 через LLM с blend `final = combinedScore * 0.6 + llmScore * 0.4`.
- [x] Дедупликация похожих книг и разных изданий: bounded Levenshtein на normalized title + author, таблицы `book_edition_groups`/`book_edition_members`, `collapseEditions` фильтр в поиске.
- [x] Персональные веса пользователя: keyword/semantic/metadata/exact/content слайдеры на странице analytics, хранятся в `book_search_meta`.
- [x] Учёт прочитанных книг + рейтинги: таблица `book_user_state` (status, rating, notes), API `/api/books/user-state`, фильтр `excludeRead`.
- [x] Оценки качества подборок (таблица `book_recommendation_ratings`, API `/api/books/recommendation-ratings`, UI verdict + score + notes на детальной странице подборки, агрегаты на списке).
- [x] Экспорт/backup `book-search.db` (см. `Реализовано`).

## Рекомендуемый порядок реализации

1. [x] `searchDb.ts` и миграции.
2. [x] `indexer.ts` с rebuild.
3. [x] FTS-only поиск.
4. [x] API `/api/books/search`.
5. [x] Подключение рекомендаций к FTS candidates.
6. [x] Очередь indexing jobs.
7. [x] Embeddings storage.
8. [x] Query embeddings и cosine search.
9. [x] Hybrid merge/rerank.
10. [x] UI диагностики индекса.

## Главное правило

AI не должен быть поисковым движком по всей библиотеке.

AI должен быть финальным аналитиком, который получает уже найденные кандидаты, выбирает must-have книги и объясняет маршрут изучения.
