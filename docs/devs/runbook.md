# Runbook — эксплуатация

> Обновлено: 2026-12-22

## Окружение

- Путь на сервере: `/opt/unlimited_disk`
- Процесс-менеджер: pm2, имя процесса `unlimited_disk`
- Порт приложения: `PORT` (по умолчанию 4010), слушает только локально, наружу — через nginx
- Состояние: каталог `data/` в корне проекта (SQLite + логи + сессия Telegram)

### Где хранится состояние

Сгенерированный `.next/standalone/server.js` первой строкой делает
`process.chdir(__dirname)` — рабочая директория процесса **всегда**
`.next/standalone`, откуда бы его ни запустили. Поэтому расположение `data/`
определяется не через `process.cwd()`, а модулем [`src/lib/paths.ts`](../../src/lib/paths.ts):

1. `UD_DATA_DIR`, если задана — абсолютный путь, побеждает везде;
2. иначе корень проекта (cwd, из которого при необходимости выходят
   на два уровня вверх из `.next/standalone`), и в нём `data/`.

Практический вывод: при стандартной раскладке `/opt/unlimited_disk` ничего
настраивать не нужно. Если состояние должно лежать на отдельном томе —
задать `UD_DATA_DIR=/var/lib/unlimited_disk`.

Проверить, какой каталог реально используется, можно через health под
администратором — поле `dataDir`. Либо глазами:

```bash
ls -la /opt/unlimited_disk/data                     # сюда должны идти записи
ls -la /opt/unlimited_disk/.next/standalone/data    # каталога быть не должно
```

### Почему в сборке есть шаг очистки

Трассировщик Next следует за файловыми обращениями, путь которых он не может
вычислить статически (`loadEnvConfig(<вычисленный каталог>)` и любой доступ,
построенный от `process.cwd()`), и копирует весь подходящий каталог в
standalone. Так туда попадали `data/` со всеми базами и `.env.local`, а затем и
исходники. Устранить это конфигурацией нельзя: `outputFileTracingExcludes`
применяется только к маршрутам, а не к `instrumentation`.

Поэтому `postbuild` запускает [`scripts/prune-standalone.mjs`](../../scripts/prune-standalone.mjs),
который оставляет в `.next/standalone` только `.next`, `node_modules`,
`package.json`, `public` и `server.js`, а всё остальное удаляет. Список —
белый, поэтому новый «протёкший» путь не появится в артефакте молча.
Ожидаемый размер сборки — около 56 МБ; гигабайты означают, что очистка не
отработала.

## Деплой

```bash
cd /opt/unlimited_disk
git pull
npm ci
npm run build          # включает postbuild: rsync статики + очистка standalone
pm2 reload ecosystem.config.cjs --env production
pm2 status unlimited_disk
```

Проверка после деплоя:

```bash
du -sh .next/standalone            # ожидаем ~50-60 МБ, не гигабайты
curl -s -o /dev/null -w '%{http_code}\n' localhost:4010/api/health   # ожидаем 200
```

### Мониторинг

`GET /api/health` доступен без авторизации и возвращает сводку:

- `200` + `status: ok` — БД читается, есть пригодная сессия Telegram
- `200` + `status: degraded` — приложение отвечает, но все сессии во FLOOD_WAIT или на паузе
- `503` + `status: down` — БД недоступна либо не настроено ни одной сессии

Анонимному клиенту отдаётся только сводка. Подробности (`checks`, состояние бота
и уведомлений) видны администратору — удобно для ручной диагностики:

```bash
curl -s -b cookies.txt localhost:4010/api/health | jq
```

### pm2

`ecosystem.config.cjs` в корне проекта:

```js
module.exports = {
  apps: [{
    name: 'unlimited_disk',
    script: '.next/standalone/server.js',
    cwd: '/opt/unlimited_disk',
    instances: 1,                       // только один экземпляр, см. ниже
    exec_mode: 'fork',
    env_production: {
      NODE_ENV: 'production',
      PORT: 4010,
      HOSTNAME: '127.0.0.1',
    },
  }],
};
```

Кластер и несколько экземпляров запускать нельзя: очередь запросов к Telegram,
пул сессий, троттлинг входа и блокировки SQLite рассчитаны на один процесс.

### nginx

```nginx
server {
    listen 443 ssl http2;
    server_name disk.example.com;

    # ... ssl_certificate / ssl_certificate_key ...

    client_max_body_size 450m;   # должен совпадать с proxyClientMaxBodySize

    location / {
        proxy_pass http://127.0.0.1:4010;

        # ОБЯЗАТЕЛЬНО: без этой строки nginx подставит Host: 127.0.0.1.
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Крупные загрузки и стриминг файлов
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

`X-Forwarded-For` нужен для троттлинга попыток входа: без него все клиенты
считаются одним и тем же и делят общий лимит.

## Логи

```bash
pm2 logs unlimited_disk --lines 200
tail -f /opt/unlimited_disk/data/app.log       # прикладной лог
tail -f /opt/unlimited_disk/data/backup.log    # лог бэкап-раннера
```

`data/app.log` растёт без ротации — подключить logrotate или чистить по расписанию.

## Бэкапы

Резервировать нужно каталог `data/` целиком: он содержит индекс диска, состояние
загрузок, токены шаринга, пользователей и строки сессий Telegram.

```bash
# снять (безопасно на работающем сервере — корректно забирает WAL)
sqlite3 data/app-state.db ".backup '/backups/app-state_$(date +%F).db'"
sqlite3 data/disk.db      ".backup '/backups/disk_$(date +%F).db'"

# восстановить
pm2 stop unlimited_disk
cp /backups/app-state_YYYY-MM-DD.db data/app-state.db
rm -f data/app-state.db-wal data/app-state.db-shm
pm2 start unlimited_disk
```

Каталог `data/` содержит секреты (`telegram-session.json`, строки сессий в
`app-state.db`) в открытом виде — права `chmod 700 data`, бэкапы шифровать.

## Известные проблемы

- **Симптом**: все запросы отвечают 500, в логе `APP_SESSION_SECRET is not set`.
  **Причина**: в production не задан ключ подписи cookie.
  **Действия**: добавить `APP_SESSION_SECRET` (`openssl rand -hex 32`) в `.env.local`, перезапустить. Все выданные ранее cookie станут недействительными.

- **Симптом**: вход администратора отдаёт 503 «Admin login is not configured».
  **Причина**: не задан `ADMIN_PASSWORD`.
  **Действия**: задать переменную и перезапустить процесс.

- **Симптом**: приложение показывает пустой диск после деплоя, а в `.next/standalone/` появился каталог `data/`.
  **Причина**: состояние адресуется относительно рабочей директории, которая у standalone-сервера равна `.next/standalone`. Такие данные стираются следующей сборкой.
  **Действия**: задать `UD_DATA_DIR` абсолютным путём и перезапустить; проверить, что новый код не использует `process.cwd()` для путей к `data/` (см. «Где хранится состояние»).

- **Симптом**: `FLOOD_WAIT` в логах, загрузки почти не идут.
  **Причина**: Telegram ограничил аккаунт. Очередь автоматически встаёт на паузу до истечения таймаута.
  **Действия**: дождаться окончания; при регулярных блокировках добавить дополнительную сессию в Настройках (пул распределит нагрузку).

- **Симптом**: файлов без копии больше `BACKUP_AUTO_FILE_COUNT`, а бэкап сам не начинается.
  **Причина**: он стоит на паузе; последний запуск закончился ошибкой (повтор через 6 часов); нет доступного аккаунта Telegram; диск ещё ни разу не копировался, а резервных групп несколько; либо в логе `Automatic backup held back` — индекс резервной группы неполный.
  **Действия**: снять паузу или запустить бэкап вручную. При `held back` сначала переиндексировать резервную группу: иначе уже скопированные файлы уйдут в неё второй раз.

- **Симптом**: файлы диска не открываются с ошибкой «Группа этого диска доступна только через аккаунт Telegram, добавленный первым».
  **Причина**: группа обычная, а первый аккаунт на паузе или отключён (см. [ADR 0004](decisions/0004-odin-akkaunt-dlya-obychnyh-grupp.md)).
  **Действия**: включить его или войти в него заново в Настройках. Не удалять: без него эти группы придётся переиндексировать.

- **Симптом**: `data/book-search.db-wal` разрастается до сотен мегабайт.
  **Причина**: WAL не успевает чекпоинтиться при постоянной фоновой индексации. Воркер индексации сам усекает журнал раз в 5 минут между батчами; если воркер выключен (`BOOK_INDEX_WORKER_AUTOSTART=0`), делать это некому.
  **Действия**: `sqlite3 data/book-search.db "PRAGMA wal_checkpoint(TRUNCATE);"` при остановленном процессе.

- **Симптом**: загрузки и бэкап идут медленно, хотя в пуле несколько аккаунтов.
  **Причина**: фоновые задачи по умолчанию выполняются по одной с паузой 500 мс — настройка под один аккаунт.
  **Действия**: поднять `TELEGRAM_QUEUE_LOW_CONCURRENCY` и снизить `TELEGRAM_QUEUE_LOW_PACING_MS`, ориентируясь на число активных сессий. При росте FLOOD_WAIT в логах вернуть обратно.

## Полезные команды

```bash
pm2 restart unlimited_disk
pm2 env 0 | grep -E 'PWD|NODE_ENV|PORT'
sqlite3 data/app-state.db "SELECT id, username, status FROM telegram_sessions;"
sqlite3 data/app-state.db "SELECT username, role, allowed_paths FROM app_users;"
```
