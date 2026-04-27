"use client";

import { useEffect, useState } from "react";
import { Settings, Save, Loader2, CheckCircle2, AlertCircle, Menu, Trash2 } from "lucide-react";
import styles from "./page.module.css";
import Sidebar from "@/components/Sidebar";

interface SettingsData {
  botToken: string;
  botTokenSet: boolean;
  notifyChatId: string;
  botReceiverEnabled: boolean;
}

interface Group {
  id: string;
  name: string;
  role: string;
}

export default function SettingsPage() {
  const [data, setData] = useState<SettingsData>({ botToken: '', botTokenSet: false, notifyChatId: '', botReceiverEnabled: true });
  const [botToken, setBotToken] = useState('');
  const [notifyChatId, setNotifyChatId] = useState('');
  const [botReceiverEnabled, setBotReceiverEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [resetConfirm, setResetConfirm] = useState<string | null>(null);
  const [resetError, setResetError] = useState('');
  const [resetDone, setResetDone] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/settings')
      .then(r => r.json())
      .then((d: SettingsData) => {
        setData(d);
        setNotifyChatId(d.notifyChatId);
        setBotReceiverEnabled(d.botReceiverEnabled);
      })
      .catch(() => setError('Failed to load settings'));
    fetch('/api/groups')
      .then(r => r.json())
      .then((d: { groups: Group[] }) => setGroups(d.groups))
      .catch(() => {});
  }, []);

  const resetGroup = async (groupId: string) => {
    setResettingId(groupId);
    setResetError('');
    setResetDone(null);
    try {
      const res = await fetch(`/api/groups/${groupId}/reset`, { method: 'POST' });
      if (!res.ok) {
        const body = await res.json();
        throw new Error(body.error || 'Reset failed');
      }
      setResetDone(groupId);
      setTimeout(() => setResetDone(null), 4000);
    } catch (e: unknown) {
      setResetError(e instanceof Error ? e.message : 'Reset failed');
    } finally {
      setResettingId(null);
      setResetConfirm(null);
    }
  };

  const save = async () => {
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botToken, notifyChatId, botReceiverEnabled }),
      });
      if (!res.ok) throw new Error('Save failed');
      setSaved(true);
      setBotToken('');
      setData(prev => ({ ...prev, botTokenSet: prev.botTokenSet || !!botToken, notifyChatId, botReceiverEnabled }));
      setTimeout(() => setSaved(false), 3000);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles['container']}>
      <Sidebar
        collapsed={sidebarCollapsed}
        onCollapse={setSidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        activePage="settings"
      />

      <div className={styles['main']}>
        <div className={styles['header']}>
          <button className={styles['hamburgerBtn']} onClick={() => setMobileMenuOpen(true)}><Menu size={24} /></button>
          <h1 className={styles['title']}><Settings size={22} /> Настройки</h1>
        </div>

        <div className={styles['content']}>
          <section className={styles['section']}>
            <h2 className={styles['sectionTitle']}>Telegram Bot</h2>

            <div className={styles['fieldGroup']}>
              <label className={styles['label']}>
                Токен бота
                {data.botTokenSet && <span className={styles['setTag']}>настроен</span>}
              </label>
              <input
                className={styles['input']}
                type="password"
                placeholder={data.botTokenSet ? '••••••••••••••••••••• (оставьте пустым, чтобы не менять)' : 'Введите токен от @BotFather'}
                value={botToken}
                onChange={e => setBotToken(e.target.value)}
              />
            </div>

            <div className={styles['fieldGroup']}>
              <label className={styles['label']}>ID чата для уведомлений</label>
              <input
                className={styles['input']}
                type="text"
                placeholder="-1001234567890"
                value={notifyChatId}
                onChange={e => setNotifyChatId(e.target.value)}
              />
              <p className={styles['hint']}>ID чата или группы, куда бот отправляет уведомления о загрузках.</p>
            </div>

            <div className={styles['fieldGroup']}>
              <label className={styles['toggleLabel']}>
                <span>Приём файлов ботом</span>
                <button
                  className={`${styles['toggle']} ${botReceiverEnabled ? styles['toggleOn'] : ''}`}
                  onClick={() => setBotReceiverEnabled(v => !v)}
                  role="switch"
                  aria-checked={botReceiverEnabled}
                >
                  <span className={styles['toggleThumb']} />
                </button>
              </label>
              <p className={styles['hint']}>Когда включено, бот принимает входящие файлы и сохраняет их на диск.</p>
            </div>

            {error && <div className={styles['errorBox']}><AlertCircle size={16} /> {error}</div>}

            <div className={styles['actions']}>
              <button className={styles['btnPrimary']} onClick={save} disabled={saving}>
                {saving ? <Loader2 size={16} className={styles['spin']} /> : saved ? <CheckCircle2 size={16} /> : <Save size={16} />}
                {saving ? 'Сохранение…' : saved ? 'Сохранено' : 'Сохранить'}
              </button>
            </div>
          </section>

          <section className={styles['section']}>
            <h2 className={styles['sectionTitle']}>Сброс дисков</h2>
            <p className={styles['hint']}>Удаляет все сообщения из Telegram-группы и очищает локальный индекс. Действие необратимо.</p>

            {resetError && <div className={styles['errorBox']}><AlertCircle size={16} /> {resetError}</div>}

            <div className={styles['groupResetList']}>
              {groups.map(group => (
                <div key={group.id} className={styles['groupResetRow']}>
                  <div className={styles['groupResetInfo']}>
                    <span className={styles['groupResetName']}>{group.name}</span>
                    <span className={styles['groupResetRole']}>{group.role === 'active' ? 'активный' : 'резерв'}</span>
                  </div>
                  {resetConfirm === group.id ? (
                    <div className={styles['groupResetConfirm']}>
                      <span className={styles['groupResetConfirmText']}>Вы уверены?</span>
                      <button
                        className={styles['btnDanger']}
                        onClick={() => resetGroup(group.id)}
                        disabled={resettingId === group.id}
                      >
                        {resettingId === group.id ? <Loader2 size={14} className={styles['spin']} /> : <Trash2 size={14} />}
                        Да, удалить
                      </button>
                      <button className={styles['btnSecondary']} onClick={() => setResetConfirm(null)}>Отмена</button>
                    </div>
                  ) : (
                    <button
                      className={resetDone === group.id ? styles['btnSuccess'] : styles['btnDanger']}
                      onClick={() => setResetConfirm(group.id)}
                      disabled={resettingId !== null}
                    >
                      {resetDone === group.id ? <CheckCircle2 size={14} /> : <Trash2 size={14} />}
                      {resetDone === group.id ? 'Очищено' : 'Очистить'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
