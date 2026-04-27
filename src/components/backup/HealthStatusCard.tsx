'use client';

import { Loader2, RefreshCw, Activity } from 'lucide-react';
import styles from '@/app/backup/page.module.css';

interface HealthStatus {
  healthy: boolean;
  botReceiver: { enabled: boolean; configured: boolean; offset: number | null; stateFileExists: boolean };
  notifications: { configured: boolean; botTokenPresent: boolean; chatIdPresent: boolean };
  checkedAt: string;
}

interface HealthStatusCardProps {
  health: HealthStatus | null;
  healthLoading: boolean;
  onRefresh: () => void;
}

export default function HealthStatusCard({ health, healthLoading, onRefresh }: HealthStatusCardProps) {
  return (
    <section className={styles['section']}>
      <div className={styles['sectionHeader']}>
        <h2><Activity size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />Состояние системы</h2>
        <button className={styles['healthRefreshBtn']} onClick={onRefresh} disabled={healthLoading} title="Обновить">
          {healthLoading ? <Loader2 size={16} className={styles['spin']} /> : <RefreshCw size={16} />}
        </button>
      </div>

      <p className={styles['sectionHint']}>
        Показывает текущее состояние двух подсистем: бота-приёмника файлов и канала уведомлений.
        Зелёная точка — параметр настроен и активен. Оранжевая — необязательно, но отсутствует. Красная — критически не настроено.
        Нажмите кнопку обновления, чтобы перепроверить состояние прямо сейчас.
      </p>

      {health ? (
        <div className={styles['healthGrid']}>
          <div className={styles['healthCard']}>
            <div className={styles['healthCardTitle']}>Приём файлов ботом</div>
            <div className={styles['healthRow']}>
              <span>Включён</span>
              <span className={`${styles['statusDot']} ${health.botReceiver.enabled ? styles['statusDotOk'] : styles['statusDotWarn']}`} />
            </div>
            <div className={styles['healthRow']}>
              <span>Токен настроен</span>
              <span className={`${styles['statusDot']} ${health.botReceiver.configured ? styles['statusDotOk'] : styles['statusDotErr']}`} />
            </div>
            <div className={styles['healthRow']}>
              <span>Файл состояния</span>
              <span className={`${styles['statusDot']} ${health.botReceiver.stateFileExists ? styles['statusDotOk'] : styles['statusDotWarn']}`} />
            </div>
            {health.botReceiver.offset !== null && (
              <div className={styles['healthRow']}>
                <span>Последний offset</span>
                <span>{health.botReceiver.offset}</span>
              </div>
            )}
          </div>

          <div className={styles['healthCard']}>
            <div className={styles['healthCardTitle']}>Уведомления</div>
            <div className={styles['healthRow']}>
              <span>Токен бота</span>
              <span className={`${styles['statusDot']} ${health.notifications.botTokenPresent ? styles['statusDotOk'] : styles['statusDotErr']}`} />
            </div>
            <div className={styles['healthRow']}>
              <span>ID чата уведомлений</span>
              <span className={`${styles['statusDot']} ${health.notifications.chatIdPresent ? styles['statusDotOk'] : styles['statusDotErr']}`} />
            </div>
            <div className={styles['healthRow']}>
              <span>Пайплайн готов</span>
              <span className={`${styles['statusDot']} ${health.notifications.configured ? styles['statusDotOk'] : styles['statusDotErr']}`} />
            </div>
            <div className={styles['healthRow']}>
              <span>Проверено в</span>
              <span>{new Date(health.checkedAt).toLocaleTimeString()}</span>
            </div>
          </div>
        </div>
      ) : (
        <div className={styles['empty']}>
          {healthLoading ? <Loader2 size={16} className={styles['spin']} /> : 'Не удалось загрузить состояние системы.'}
        </div>
      )}
    </section>
  );
}
