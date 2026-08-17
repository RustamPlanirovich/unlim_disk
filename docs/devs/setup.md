# Setup — запуск проекта с нуля

> Обновлено: 2026-08-17

## Требования

- Node.js 20+ (нужен нативный модуль `better-sqlite3` — на сервере должны быть `python3`, `make`, `g++`)
- `rsync` (используется в `postbuild`)
- Аккаунт Telegram и приложение на https://my.telegram.org (`api_id` / `api_hash`)
- Группа-супергруппа Telegram, где хранятся файлы (id с префиксом `-100`)

## Установка

```bash
git clone <репозиторий> unlimited_disk
cd unlimited_disk
npm ci
cp .env.local.example .env.local
```

## Переменные окружения

Полный список с комментариями — в [.env.local.example](../../.env.local.example). Обязательный минимум:

| Переменная | Назначение |
|---|---|
| `TELEGRAM_API_ID`, `TELEGRAM_API_HASH` | Доступ к MTProto |
| `TELEGRAM_GROUP_ID` | Группа-хранилище, формат `-100…` |
| `APP_SESSION_SECRET` | **Обязательна в production.** Ключ подписи cookie сессии |
| `ADMIN_PASSWORD` | Пароль администратора для формы входа |

Сгенерировать секрет:

```bash
openssl rand -hex 32
```

Без `APP_SESSION_SECRET` при `NODE_ENV=production` сервер откажется выдавать и проверять
cookie — это сделано намеренно, чтобы ключ подписи не подменялся молча на `TELEGRAM_API_HASH`.

Без `ADMIN_PASSWORD` вход администратора через форму невозможен, и попытка входа вернёт
`503` с записью в лог.

### Переменные доступа

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `ALLOW_SELF_REGISTRATION` | `0` | Разрешить посетителям самим заводить аккаунт на `/setup` |
| `LOCAL_ADMIN_BYPASS` | вкл. в dev, выкл. в production | Считать запросы с `Host: localhost` админскими |

`LOCAL_ADMIN_BYPASS` нельзя включать на сервере, доступном из сети: заголовок `Host`
контролируется клиентом. Подробности — в [ADR 0001](decisions/0001-model-autentifikacii.md).

## Первый запуск

```bash
npm run dev          # http://localhost:4010
```

Схема SQLite создаётся автоматически при первом обращении (`data/app-state.db`),
отдельной команды миграции нет.

Дальше откроется `/setup`. Пока к инстансу не привязан ни один Telegram-аккаунт,
доступен режим первичной настройки: вход по QR-коду или по номеру телефона без
предварительной авторизации. После первой успешной привязки это окно закрывается —
дальше сменить Telegram-аккаунт может только администратор.

## Проверка

```bash
curl -s localhost:4010/api/health
```

Развёртывание на сервере — см. [runbook.md](runbook.md).
