'use client';

import { Loader2, RefreshCw, Activity } from 'lucide-react';
import styles from '@/app/backup/page.module.css';

type CheckStatus = 'ok' | 'degraded' | 'down';

interface HealthCheck {
  status: CheckStatus;
  detail?: string;
}

interface TelegramCheck extends HealthCheck {
  total?: number;
  usable?: number;
}

/**
 * What /api/health answers. Everything past the summary (`healthy`, `status`,
 * `checkedAt`) comes back only for an admin session, so it is all optional
 * here: a page whose session expired, or a non-admin reply, used to crash the
 * card on `health.botReceiver.enabled`.
 */
interface HealthStatus {
  healthy: boolean;
  status?: CheckStatus;
  checkedAt: string;
  checks?: { database?: HealthCheck; telegram?: TelegramCheck };
  botReceiver?: { enabled: boolean; configured: boolean; offset: number | null; stateFileExists: boolean };
  notifications?: { configured: boolean; botTokenPresent: boolean; chatIdPresent: boolean };
}

interface HealthStatusCardProps {
  health: HealthStatus | null;
  healthLoading: boolean;
  onRefresh: () => void;
}

const STATUS_TEXT: Record<CheckStatus, string> = {
  ok: 'Всё работает',
  degraded: 'Работает с ограничениями',
  down: 'Не работает',
};

function dotClass(status: CheckStatus | undefined): string {
  if (status === 'ok') return styles['statusDotOk'] ?? '';
  if (status === 'degraded') return styles['statusDotWarn'] ?? '';
  return styles['statusDotErr'] ?? '';
}

function Dot({ status, label }: { status: CheckStatus | undefined; label: string }) {
  return <span className={`${styles['statusDot']} ${dotClass(status)}`} role="img" aria-label={label} />;
}

function okWarnErr(value: boolean, missing: CheckStatus): CheckStatus {
  return value ? 'ok' : missing;
}

export default function HealthStatusCard({ health, healthLoading, onRefresh }: HealthStatusCardProps) {
  // The overall verdict the server computed from the database and the Telegram
  // sessions. The card used to look only at the bot and notification settings,
  // so it stayed green while every Telegram session was flooded or missing.
  const overall: CheckStatus | undefined = health === null
    ? undefined
    : health.status ?? (health.healthy ? 'ok' : 'down');
  const database = health?.checks?.database;
  const telegram = health?.checks?.telegram;
  const botReceiver = health?.botReceiver;
  const notifications = health?.notifications;

  return (
    <section className={styles['section']}>
      <div className={styles['sectionHeader']}>
        <h2><Activity size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} aria-hidden="true" />Состояние системы</h2>
        <button
          className={styles['healthRefreshBtn']}
          onClick={onRefresh}
          disabled={healthLoading}
          title="Обновить"
          aria-label="Обновить состояние системы"
        >
          {healthLoading ? <Loader2 size={16} className={styles['spin']} /> : <RefreshCw size={16} />}
        </button>
      </div>

      <p className={styles['sectionHint']}>
        Сверху — общий итог проверки: база данных и Telegram-сессии, без которых файлы не читаются и не загружаются.
        Ниже — бот-приёмник файлов и канал уведомлений.
        Зелёная точка — работает или настроено. Оранжевая — работает с ограничениями или необязательно, но отсутствует. Красная — не работает или критически не настроено.
        Нажмите кнопку обновления, чтобы перепроверить состояние прямо сейчас.
      </p>

      {health ? (
        <>
          <div className={styles['healthCard']} style={{ marginTop: 8 }}>
            <div className={styles['healthRow']}>
              <strong>Итог: {overall !== undefined ? STATUS_TEXT[overall] : 'неизвестно'}</strong>
              <Dot status={overall} label={overall !== undefined ? STATUS_TEXT[overall] : 'Неизвестно'} />
            </div>
            {database !== undefined && (
              <div className={styles['healthRow']}>
                <span>База данных{database.detail !== undefined ? ` — ${database.detail}` : ''}</span>
                <Dot status={database.status} label={STATUS_TEXT[database.status]} />
              </div>
            )}
            {telegram !== undefined && (
              <div className={styles['healthRow']}>
                <span>
                  Telegram-сессии
                  {telegram.total !== undefined && telegram.usable !== undefined ? `: доступно ${telegram.usable} из ${telegram.total}` : ''}
                  {telegram.detail !== undefined ? ` — ${telegram.detail}` : ''}
                </span>
                <Dot status={telegram.status} label={STATUS_TEXT[telegram.status]} />
              </div>
            )}
            {database === undefined && telegram === undefined && (
              <div className={styles['healthRow']}>
                <span>Подробности доступны только администратору — войдите заново, если сессия истекла.</span>
              </div>
            )}
          </div>

          {(botReceiver !== undefined || notifications !== undefined) && (
            <div className={styles['healthGrid']}>
              {botReceiver !== undefined && (
                <div className={styles['healthCard']}>
                  <div className={styles['healthCardTitle']}>Приём файлов ботом</div>
                  <div className={styles['healthRow']}>
                    <span>Включён</span>
                    <Dot status={okWarnErr(botReceiver.enabled, 'degraded')} label={botReceiver.enabled ? 'Да' : 'Нет'} />
                  </div>
                  <div className={styles['healthRow']}>
                    <span>Токен настроен</span>
                    <Dot status={okWarnErr(botReceiver.configured, 'down')} label={botReceiver.configured ? 'Да' : 'Нет'} />
                  </div>
                  <div className={styles['healthRow']}>
                    <span>Файл состояния</span>
                    <Dot status={okWarnErr(botReceiver.stateFileExists, 'degraded')} label={botReceiver.stateFileExists ? 'Есть' : 'Нет'} />
                  </div>
                  {botReceiver.offset !== null && (
                    <div className={styles['healthRow']}>
                      <span>Последний offset</span>
                      <span>{botReceiver.offset}</span>
                    </div>
                  )}
                </div>
              )}

              {notifications !== undefined && (
                <div className={styles['healthCard']}>
                  <div className={styles['healthCardTitle']}>Уведомления</div>
                  <div className={styles['healthRow']}>
                    <span>Токен бота</span>
                    <Dot status={okWarnErr(notifications.botTokenPresent, 'down')} label={notifications.botTokenPresent ? 'Есть' : 'Нет'} />
                  </div>
                  <div className={styles['healthRow']}>
                    <span>ID чата уведомлений</span>
                    <Dot status={okWarnErr(notifications.chatIdPresent, 'down')} label={notifications.chatIdPresent ? 'Есть' : 'Нет'} />
                  </div>
                  <div className={styles['healthRow']}>
                    <span>Пайплайн готов</span>
                    <Dot status={okWarnErr(notifications.configured, 'down')} label={notifications.configured ? 'Да' : 'Нет'} />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className={styles['healthRow']} style={{ marginTop: 8 }}>
            <span>Проверено в</span>
            <span>{typeof health.checkedAt === 'string' ? new Date(health.checkedAt).toLocaleTimeString() : '—'}</span>
          </div>
        </>
      ) : (
        <div className={styles['empty']}>
          {healthLoading ? <Loader2 size={16} className={styles['spin']} /> : 'Не удалось загрузить состояние системы.'}
        </div>
      )}
    </section>
  );
}
