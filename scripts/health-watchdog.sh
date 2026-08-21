#!/usr/bin/env bash
#
# Перезапускает unlim-disk, когда процесс жив для PM2, но не отвечает.
#
# Отказ, ради которого это написано, выглядел так: WASM-модуль в воркере сделал
# abort, главный поток остался ждать мёртвый воркер, event loop встал. Порт при
# этом слушался, PM2 видел статус online, max_memory_restart не срабатывал —
# память была в норме. Снаружи это 130 неприняных соединений в очереди и полное
# молчание до тех пор, пока человек не заметит. Простой длился девять минут.
#
# Что здесь важнее скорости реакции — не устроить своими руками цикл
# перезапусков. Поэтому: только это приложение по имени, порог в несколько
# подряд неудачных проверок, и жёсткий потолок частоты перезапусков.
#
# Ставится в root-crontab (cron даёт минутную гранулярность, flock не даёт
# запускам наложиться — в худшем случае проход занимает около минуты):
#
#   * * * * * flock -n /tmp/unlim-disk-watchdog.lock \
#       /opt/unlim_disk/scripts/health-watchdog.sh >> /opt/unlim_disk/logs/watchdog.log 2>&1
#
# При живом приложении не печатает ничего, поэтому непустой лог — это всегда
# либо инцидент, либо причина, по которой скрипт решил не вмешиваться.
set -uo pipefail

APP_NAME="unlim-disk"
HEALTH_URL="${WATCHDOG_HEALTH_URL:-http://127.0.0.1:4010/api/health}"
CURL_TIMEOUT="${WATCHDOG_TIMEOUT:-8}"
# Пробы внутри одного запуска: cron даёт минутную гранулярность, а этого мало,
# чтобы отличить вставший процесс от перезапуска на деплое.
PROBES="${WATCHDOG_PROBES:-3}"
PROBE_GAP="${WATCHDOG_PROBE_GAP:-10}"
# Не перезапускать чаще, иначе падающее на старте приложение попадёт в цикл, а
# логи и Telegram-сессии не переживут его молча.
MIN_RESTART_GAP_SECONDS="${WATCHDOG_MIN_GAP:-600}"

STATE_DIR="${WATCHDOG_STATE_DIR:-/opt/unlim_disk/data}"
STAMP_FILE="$STATE_DIR/watchdog-last-restart"

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

probe() {
  curl -fsS -o /dev/null -m "$CURL_TIMEOUT" "$HEALTH_URL" 2>/dev/null
}

# Молчание при живом приложении — сознательно: этот скрипт запускается каждую
# минуту, и строка «всё хорошо» в логе только мешает найти строку о сбое.
for attempt in $(seq 1 "$PROBES"); do
  if probe; then
    exit 0
  fi
  [ "$attempt" -lt "$PROBES" ] && sleep "$PROBE_GAP"
done

# Приложение, которое PM2 сам останавливал или перезапускает прямо сейчас, — не
# наш случай: трогать его значит вмешаться в чужое решение.
STATUS="$(pm2 jlist 2>/dev/null \
  | python3 -c "
import json, sys
try:
    apps = json.load(sys.stdin)
except Exception:
    print('unknown'); raise SystemExit
for app in apps:
    if app.get('name') == '$APP_NAME':
        print(app.get('pm2_env', {}).get('status', 'unknown')); raise SystemExit
print('missing')
" 2>/dev/null)"

if [ "$STATUS" != "online" ]; then
  log "$APP_NAME не отвечает, но статус PM2 — '$STATUS'; не вмешиваюсь"
  exit 0
fi

NOW="$(date +%s)"
LAST=0
[ -f "$STAMP_FILE" ] && LAST="$(cat "$STAMP_FILE" 2>/dev/null || echo 0)"
case "$LAST" in ''|*[!0-9]*) LAST=0 ;; esac

SINCE=$((NOW - LAST))
if [ "$SINCE" -lt "$MIN_RESTART_GAP_SECONDS" ]; then
  log "$APP_NAME не отвечает, но перезапуск был $SINCE с назад (порог $MIN_RESTART_GAP_SECONDS с); жду"
  exit 0
fi

log "$APP_NAME не ответил $PROBES раза подряд при статусе online — перезапускаю"
echo "$NOW" > "$STAMP_FILE"
if pm2 restart "$APP_NAME" --update-env >/dev/null 2>&1; then
  sleep 15
  if probe; then
    log "$APP_NAME поднялся после перезапуска"
  else
    log "$APP_NAME всё ещё не отвечает после перезапуска — нужен человек"
  fi
else
  log "не удалось выполнить pm2 restart $APP_NAME"
fi
