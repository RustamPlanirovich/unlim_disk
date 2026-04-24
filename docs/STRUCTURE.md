# Структура проекта

Короткая карта — где что лежит и зачем.

## Корень

```
unlimited_disk/
├── src/            # Весь исходный код
├── public/         # Статика (отдаётся Next.js как есть)
├── docs/           # Внутренняя документация (оптимизации, Material You, etc.)
├── data/           # Рантайм-состояние на диске (rate limiter, и т.п.)
├── .env.local      # Секреты (Telegram API, и т.п.) — не коммитить
└── next.config.ts  # Конфиг Next.js (headers, images, compress)
```

## `src/app/` — страницы и API (Next.js App Router)

Папки = URL. Каждый `page.tsx` = страница, каждый `route.ts` = API endpoint.

```
app/
├── layout.tsx              # Корневой layout, ThemeProvider
├── page.tsx                # Главная страница — файловый менеджер ("Диск")
├── globals.css             # Глобальные стили + Material You CSS-переменные
├── page.module.css         # Стили главной страницы
│
├── books/                  # /books — библиотека книг
│   ├── page.tsx
│   └── page.module.css
│
├── setup/                  # /setup — первичная настройка Telegram-аккаунта
│   ├── page.tsx
│   └── page.module.css
│
└── api/                    # /api/* — серверные endpoints
    ├── auth/               # Авторизация Telegram (login)
    ├── files/              # Листинг файлов в "Диске"
    ├── upload/             # Загрузка одного файла
    ├── bulk-upload/        # Пакетная загрузка через очередь
    ├── upload-status/      # Прогресс пакетной загрузки
    ├── stream/             # Отдача файла клиенту (streaming)
    ├── delete/             # Удаление файла/папки
    ├── rename/             # Переименование
    ├── move/               # Перемещение
    ├── create-folder/      # Создание папки
    ├── create-text/        # Создать текстовый файл
    ├── update-text/        # Обновить содержимое текстового файла
    ├── metadata/           # Обновить метаданные книги
    ├── extract-cover/      # Извлечь обложку (PDF/EPUB)
    └── share/text/[id]/    # Публичная ссылка на текст
```

## `src/components/` — React-компоненты

Сгруппированы по доменам.

```
components/
├── viewers/        # Просмотрщики файлов
│   ├── EpubViewer.tsx          # Обёртка с dynamic import
│   ├── EpubViewerCore.tsx      # Реальный EPUB-ридер (epubjs)
│   ├── EpubCover.tsx           # Рендер обложки EPUB
│   ├── PdfViewer.tsx           # PDF через pdfjs-dist
│   └── PdfCover.tsx            # Рендер обложки PDF
│
├── upload/         # UI для загрузки
│   └── BulkUploadModal.tsx     # Модалка пакетной загрузки
│
├── theme/          # Тема (Material You)
│   ├── ThemeToggle.tsx
│   └── ThemeToggle.module.css
│
└── common/         # Переиспользуемое
    ├── LazyImage.tsx           # IntersectionObserver + fallback
    ├── LazyImage.module.css
    └── VirtualizedFileList.tsx # react-window список файлов
```

## `src/lib/` — бизнес-логика и утилиты

```
lib/
├── telegram/       # Всё про Telegram MTProto
│   ├── client.ts               # Singleton TelegramClient + auth
│   └── messageCache.ts         # Кэш списка сообщений (файлы)
│
├── upload/         # Upload pipeline
│   ├── uploadQueue.ts          # Персистентная очередь задач
│   ├── uploadWorker.ts         # Воркер, шлющий файлы в Telegram
│   └── rateLimiter.ts          # Rate limit с персистом в data/
│
├── files/          # Работа с файлами на клиенте
│   ├── fileTypes.ts            # Типы по расширению (book/audio/...)
│   └── formatters.ts           # formatSize/formatSpeed/formatTime
│
├── theme/          # Тема
│   └── colorExtractor.ts       # Material You: палитра из обложки
│
├── drive/          # Типы и утилиты страницы "Диск"
│   └── types.ts                # DriveItem, MoveContext, helpers
│
├── books/          # Типы и утилиты страницы "Библиотека"
│   └── types.ts                # BookItem, CATEGORIES, BOOK_EXTENSIONS
│
├── http/           # HTTP-утилиты клиента
│   └── uploadWithProgress.ts   # XHR-обёртка c onProgress
│
└── core/           # Базовые утилиты
    ├── validation.ts           # Валидаторы ввода + ValidationError
    └── performanceMonitor.ts   # Метрики памяти/операций
```

## `src/` — прочее

```
src/
├── contexts/       # React contexts
│   └── ThemeContext.tsx        # Глобальное состояние темы
│
├── hooks/          # React hooks
│   └── useThemeDetection.ts    # light/dark/system
│
├── types/          # Общие TypeScript типы
│   └── index.ts
│
└── scripts/        # CLI-скрипты (tsx src/scripts/*.ts)
    ├── login.js                # Первичный логин в Telegram
    └── webdav.ts               # Поднять WebDAV-сервер (npm run mount)
```

## Импорты

Используется алиас `@/*` → `src/*` (см. `tsconfig.json`). Пример:

```ts
import { getTelegramClient } from "@/lib/telegram/client";
import ThemeToggle from "@/components/theme/ThemeToggle";
```

## Куда смотреть первым делом

- **Хочу изменить UI главной** → [src/app/page.tsx](../src/app/page.tsx)
- **Хочу добавить API endpoint** → [src/app/api/](../src/app/api/)
- **Хочу поправить логику загрузки** → [src/lib/upload/](../src/lib/upload/)
- **Хочу поправить ридер книг** → [src/components/viewers/](../src/components/viewers/)
- **Хочу поменять тему/цвета** → [src/lib/theme/](../src/lib/theme/) + [src/contexts/ThemeContext.tsx](../src/contexts/ThemeContext.tsx)
