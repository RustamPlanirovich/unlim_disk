"use client";

import { useEffect, useState } from "react";
import {
  Settings,
  Save,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Menu,
  Trash2,
  Plus,
  X,
  Play,
  Pause,
  QrCode,
  PhoneCall,
  Lock,
  RefreshCw,
  Clock,
} from "lucide-react";
import styles from "./page.module.css";
import Sidebar from "@/components/Sidebar";
import { parseSections, serializeSections, USER_SECTIONS, type SectionId } from "@/lib/auth/sections";
import { resolveAllowedGroupIds, serializeGroupIds } from "@/lib/auth/groupAccess";
import { formatSize } from "@/lib/files/formatters";
import QRCode from "qrcode";

interface SettingsData {
  botToken: string;
  botTokenSet: boolean;
  notifyChatId: string;
  botReceiverEnabled: boolean;
  userCollectionsPerMonth: number;
}

/** The two settings sections that save to /api/settings, each on its own. */
type SettingsSection = 'bot' | 'collections';

interface SaveStatus {
  saving: boolean;
  saved: boolean;
  error: string;
}

const IDLE_SAVE: SaveStatus = { saving: false, saved: false, error: '' };

interface Group {
  id: string;
  name: string;
  role: string;
}

interface SessionStats {
  id: string;
  phoneNumber: string | null;
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  status: string;
  floodedUntil: number;
  pausedUntil: number;
  activeRequests: number;
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
}

interface ManageableUser {
  username: string;
  role: 'admin' | 'user';
  allowed_paths: string;
  can_share?: number;
  restrict_files?: number;
  restrict_folders?: number;
  allowed_sections?: string;
  allowed_groups?: string;
  /** Null until the account has actually opened its personal section. */
  quota?: { limitBytes: number; usedBytes: number; trashBytes: number } | null;
}

const GIB = 1024 ** 3;

/** Разделы, в которых виден выбор диска: без любого из них гранты бесполезны. */
const DISK_AWARE_SECTIONS: readonly SectionId[] = ['books', 'drive', 'favorites'] as const;

/** Human-readable summary of a user's tabs for the collapsed row. */
function sectionLabels(raw: string | undefined): string {
  const ids = parseSections(raw);
  if (ids.length === 0) return '(нет)';
  return USER_SECTIONS.filter(s => ids.includes(s.id)).map(s => s.label).join(', ');
}

function getDeliveryMessage(deliveryMethod?: string): string {
  if (deliveryMethod === 'telegram-app') {
    return 'Telegram отправил код в приложение Telegram на другом устройстве.';
  }
  if (deliveryMethod === 'sms') {
    return 'Telegram отправил код по SMS. Если SMS не пришло, подождите минуту и запросите код ещё раз.';
  }
  if (deliveryMethod === 'call') {
    return 'Telegram отправит код звонком. Введите цифры из звонка.';
  }
  if (deliveryMethod === 'email') {
    return 'Telegram отправил код на привязанную почту.';
  }
  return 'Код запрошен. Проверьте Telegram или SMS для этого номера.';
}

export default function SettingsPage() {
  const [data, setData] = useState<SettingsData>({ botToken: '', botTokenSet: false, notifyChatId: '', botReceiverEnabled: true, userCollectionsPerMonth: 5 });
  const [botToken, setBotToken] = useState('');
  const [notifyChatId, setNotifyChatId] = useState('');
  const [botReceiverEnabled, setBotReceiverEnabled] = useState(true);
  const [userCollectionsPerMonth, setUserCollectionsPerMonth] = useState('5');
  // Per section: one shared status showed the bot section's error under the
  // collections button and "saved" on a section that was never sent.
  const [saveStatus, setSaveStatus] = useState<Record<SettingsSection, SaveStatus>>({ bot: IDLE_SAVE, collections: IDLE_SAVE });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [resetConfirm, setResetConfirm] = useState<string | null>(null);
  const [resetError, setResetError] = useState('');
  const [resetDone, setResetDone] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  // User management states
  const [users, setUsers] = useState<ManageableUser[]>([]);
  const [userError, setUserError] = useState('');
  const [editingUser, setEditingUser] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<'admin' | 'user'>('user');
  const [editAllowedPaths, setEditAllowedPaths] = useState('');
  const [editSections, setEditSections] = useState<SectionId[]>([]);
  const [editGroups, setEditGroups] = useState<string[]>([]);
  const [editCanShare, setEditCanShare] = useState<boolean>(true);
  // Held as a GiB string so the field stays editable while being typed into.
  const [editQuotaGib, setEditQuotaGib] = useState('');
  const [defaultQuotaBytes, setDefaultQuotaBytes] = useState(100 * GIB);
  const [editRestrictFiles, setEditRestrictFiles] = useState<boolean>(false);
  const [editRestrictFolders, setEditRestrictFolders] = useState<boolean>(false);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [deletingUser, setDeletingUser] = useState<string | null>(null);

  // Session Pool states
  const [sessions, setSessions] = useState<SessionStats[]>([]);
  const [showAddSession, setShowAddSession] = useState(false);
  const [addStep, setAddStep] = useState<"phone" | "code" | "password">("phone");
  const [addAuthMode, setAddAuthMode] = useState<"qr" | "phone">("qr");
  const [addPhone, setAddPhone] = useState("");
  const [addCode, setAddCode] = useState("");
  const [addPassword, setAddPassword] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [addError, setAddError] = useState("");
  const [addDeliveryMessage, setAddDeliveryMessage] = useState("");
  const [qrSessionId, setQrSessionId] = useState("");
  const [qrLink, setQrLink] = useState("");
  const [qrImage, setQrImage] = useState("");
  const [qrExpiresAt, setQrExpiresAt] = useState(0);

  const [tempSession, setTempSession] = useState("");
  const [phoneCodeHash, setPhoneCodeHash] = useState("");

  const fetchSessions = () => {
    fetch('/api/telegram-sessions')
      .then(r => r.json())
      .then((d: { sessions?: SessionStats[] }) => {
        if (d.sessions) setSessions(d.sessions);
      })
      .catch(() => {});
  };

  useEffect(() => {
    fetch('/api/settings')
      // A refused or failed read is not settings: treating its error body as
      // data left both forms blank, and saving them would write the blanks.
      .then(async r => {
        if (!r.ok) throw new Error(`settings ${r.status}`);
        return r.json() as Promise<SettingsData>;
      })
      .then((d: SettingsData) => {
        setData(d);
        setNotifyChatId(d.notifyChatId);
        setBotReceiverEnabled(d.botReceiverEnabled);
        setUserCollectionsPerMonth(String(d.userCollectionsPerMonth ?? 5));
      })
      // Both sections, since either one saved now would write its blank
      // defaults over the stored values.
      .catch(() => setSaveStatus(prev => ({
        bot: { ...prev.bot, error: 'Не удалось загрузить настройки' },
        collections: { ...prev.collections, error: 'Не удалось загрузить настройки' },
      })));

    fetch('/api/groups')
      .then(r => r.json())
      // `?? []`: on a 403 or 500 the body has no `groups`, and an undefined list
      // took the whole settings page down at the first `groups.find`.
      .then((d: { groups?: Group[] }) => setGroups(d.groups ?? []))
      .catch(() => {});

    fetch('/api/admin/users')
      .then(r => {
        if (!r.ok) throw new Error('Not authorized');
        return r.json();
      })
      .then((d: { users: ManageableUser[]; defaultQuotaBytes?: number }) => {
        setUsers(d.users);
        if (typeof d.defaultQuotaBytes === 'number') setDefaultQuotaBytes(d.defaultQuotaBytes);
      })
      .catch(() => {});

    fetchSessions();
    const interval = setInterval(fetchSessions, 5000);
    return () => clearInterval(interval);
  }, []);

  // QR Code generation
  useEffect(() => {
    if (!qrLink) {
      setQrImage("");
      return;
    }
    QRCode.toDataURL(qrLink, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 180,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then(setQrImage)
      .catch(() => setAddError("Failed to render QR code."));
  }, [qrLink]);

  // QR status polling
  useEffect(() => {
    if (!qrSessionId || addAuthMode !== "qr" || !showAddSession || addStep !== "phone") return;

    const interval = window.setInterval(async () => {
      try {
        const res = await fetch("/api/telegram-sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "qrPoll", qrSessionId }),
        });
        const data = await res.json();

        if (res.status === 410 || data.expired) {
          setAddError("QR-код устарел. Обновите QR-код.");
          setQrSessionId("");
          setQrLink("");
          setQrExpiresAt(0);
          return;
        }

        if (!res.ok) throw new Error(data.error);

        if (data.requiresPassword) {
          setTempSession(data.tempSession);
          setAddStep("password");
          return;
        }

        if (data.ok) {
          // Success
          setShowAddSession(false);
          resetAddForm();
          fetchSessions();
        }
      } catch (e: unknown) {
        setAddError(e instanceof Error ? e.message : "Failed to check QR login.");
      }
    }, 2000);

    return () => window.clearInterval(interval);
  }, [addAuthMode, qrSessionId, showAddSession, addStep]);

  const requestQrCode = async () => {
    setAddLoading(true);
    setAddError("");
    try {
      const res = await fetch("/api/telegram-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "qrStart" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setQrSessionId(data.qrSessionId);
      setQrLink(data.qrLink);
      setQrExpiresAt(data.expiresAt);
    } catch (e: unknown) {
      setAddError(e instanceof Error ? e.message : "Failed to create QR code.");
    } finally {
      setAddLoading(false);
    }
  };

  const requestPhoneCode = async () => {
    if (!addPhone) return;
    setAddLoading(true);
    setAddError("");
    try {
      const res = await fetch("/api/telegram-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sendCode", phoneNumber: addPhone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setTempSession(data.tempSession);
      setPhoneCodeHash(data.phoneCodeHash);
      setAddDeliveryMessage(data.message || getDeliveryMessage(data.deliveryMethod));
      setAddStep("code");
    } catch (e: unknown) {
      setAddError(e instanceof Error ? e.message : "Failed to send code.");
    } finally {
      setAddLoading(false);
    }
  };

  const submitCode = async () => {
    if (!addCode) return;
    setAddLoading(true);
    setAddError("");
    try {
      const res = await fetch("/api/telegram-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "signIn",
          phoneNumber: addPhone,
          phoneCode: addCode,
          phoneCodeHash,
          tempSession
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      if (data.requiresPassword) {
        setTempSession(data.tempSession);
        setAddStep("password");
        return;
      }

      setShowAddSession(false);
      resetAddForm();
      fetchSessions();
    } catch (e: unknown) {
      setAddError(e instanceof Error ? e.message : "Failed to sign in.");
    } finally {
      setAddLoading(false);
    }
  };

  const submitPassword = async () => {
    if (!addPassword) return;
    setAddLoading(true);
    setAddError("");
    try {
      const res = await fetch("/api/telegram-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "checkPassword",
          password: addPassword,
          tempSession
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setShowAddSession(false);
      resetAddForm();
      fetchSessions();
    } catch (e: unknown) {
      setAddError(e instanceof Error ? e.message : "Incorrect password.");
    } finally {
      setAddLoading(false);
    }
  };

  const resetAddForm = () => {
    setAddStep("phone");
    setAddPhone("");
    setAddCode("");
    setAddPassword("");
    setAddError("");
    setAddDeliveryMessage("");
    setQrSessionId("");
    setQrLink("");
    setQrImage("");
    setQrExpiresAt(0);
    setTempSession("");
    setPhoneCodeHash("");
  };

  const toggleSessionPause = async (session: SessionStats) => {
    const nextPaused = session.status !== 'paused';
    try {
      const res = await fetch('/api/telegram-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'togglePause', id: session.id, paused: nextPaused }),
      });
      if (res.ok) fetchSessions();
    } catch {}
  };

  const deleteSession = async (session: SessionStats) => {
    const details = session.username ? `@${session.username}` : (session.phoneNumber || session.id);
    if (!confirm(`Вы уверены, что хотите удалить аккаунт ${details} из пула?`)) return;
    try {
      const res = await fetch('/api/telegram-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id: session.id }),
      });
      if (res.ok) fetchSessions();
    } catch {}
  };

  // The active disk is what an unconfigured grant resolves to, and backup
  // groups are never grantable — they hold a copy of another disk.
  const activeGroupId = groups.find(group => group.role === 'active')?.id ?? '';
  const grantableGroups = groups.filter(group => group.role !== 'backup');

  /** Human-readable summary of a user's disks for the collapsed row. */
  const groupLabels = (raw: string | undefined): string => {
    const ids = resolveAllowedGroupIds(raw, activeGroupId);
    if (ids.length === 0) return '(нет)';
    return ids.map(id => groups.find(group => group.id === id)?.name ?? id).join(', ');
  };

  const startEdit = (user: ManageableUser) => {
    setEditingUser(user.username);
    setEditRole(user.role);
    setEditSections(parseSections(user.allowed_sections));
    setEditGroups(resolveAllowedGroupIds(user.allowed_groups, activeGroupId));
    setEditAllowedPaths(user.allowed_paths);
    setEditCanShare(user.can_share !== 0);
    setEditRestrictFiles(user.restrict_files === 1);
    setEditRestrictFolders(user.restrict_folders === 1);
    setEditQuotaGib(user.quota ? String(Math.round(user.quota.limitBytes / GIB)) : '');
  };

  /**
   * The limit to send, or undefined to leave it alone.
   *
   * An empty field means "not changing it" rather than "zero": the account may
   * have no space yet, and sending a number would provision one for a user who
   * has never asked for the section.
   */
  const quotaBytesToSend = (): number | undefined => {
    const trimmed = editQuotaGib.trim();
    if (trimmed === '') return undefined;
    const gib = Number(trimmed);
    if (!Number.isFinite(gib) || gib < 0) return undefined;
    return Math.round(gib * GIB);
  };

  const handleSaveUser = async (username: string) => {
    setUpdatingUserId(username);
    setUserError('');
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update',
          username,
          role: editRole,
          allowedPaths: editAllowedPaths,
          canShare: editCanShare,
          restrictFiles: editRestrictFiles,
          restrictFolders: editRestrictFolders,
          allowedSections: editSections,
          allowedGroups: editGroups,
          ...(quotaBytesToSend() !== undefined ? { quotaBytes: quotaBytesToSend() } : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json();
        throw new Error(body.error || 'Failed to update user');
      }
      setUsers(prev => prev.map(u => u.username === username ? {
        ...u,
        role: editRole,
        allowed_paths: editAllowedPaths,
        can_share: editCanShare ? 1 : 0,
        restrict_files: editRestrictFiles ? 1 : 0,
        restrict_folders: editRestrictFolders ? 1 : 0,
        allowed_sections: serializeSections(editSections),
        allowed_groups: serializeGroupIds(editGroups)
      } : u));
      setEditingUser(null);
    } catch (e: unknown) {
      setUserError(e instanceof Error ? e.message : 'Failed to update user');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleDeleteUser = async (username: string) => {
    if (!confirm(`Вы уверены, что хотите удалить пользователя ${username}?`)) return;
    setDeletingUser(username);
    setUserError('');
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', username }),
      });
      if (!res.ok) {
        const body = await res.json();
        throw new Error(body.error || 'Failed to delete user');
      }
      setUsers(prev => prev.filter(u => u.username !== username));
    } catch (e: unknown) {
      setUserError(e instanceof Error ? e.message : 'Failed to delete user');
    } finally {
      setDeletingUser(null);
    }
  };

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

  const logout = async () => {
    setLoggingOut(true);
    setLogoutError('');
    try {
      const res = await fetch('/api/logout', { method: 'POST' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Не удалось отвязать сессию' }));
        throw new Error(body.error || 'Logout failed');
      }
      window.location.href = '/setup';
    } catch (e: unknown) {
      setLogoutError(e instanceof Error ? e.message : 'Logout failed');
      setLoggingOut(false);
      setLogoutConfirm(false);
    }
  };

  // Blank field means "keep the default", not "forbid every user".
  const collectionsPerMonthValue = userCollectionsPerMonth.trim() === ''
    ? 5
    : Math.max(0, Math.min(100, Math.floor(Number(userCollectionsPerMonth)) || 0));

  const patchSaveStatus = (section: SettingsSection, patch: Partial<SaveStatus>) => {
    setSaveStatus(prev => ({ ...prev, [section]: { ...prev[section], ...patch } }));
  };

  /**
   * Sends one section's fields. The API updates only the fields present in the
   * body, so the other section's unsaved edits are neither sent nor lost.
   */
  const saveSection = async (section: SettingsSection, body: Record<string, unknown>): Promise<boolean> => {
    patchSaveStatus(section, { saving: true, saved: false, error: '' });
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(typeof payload.error === 'string' && payload.error !== '' ? payload.error : 'Не удалось сохранить настройки');
      }
      patchSaveStatus(section, { saving: false, saved: true });
      setTimeout(() => patchSaveStatus(section, { saved: false }), 3000);
      return true;
    } catch (e: unknown) {
      patchSaveStatus(section, { saving: false, error: e instanceof Error ? e.message : 'Не удалось сохранить настройки' });
      return false;
    }
  };

  const saveBotSettings = async () => {
    const token = botToken;
    // An empty token means "keep the stored one"; the API ignores it.
    if (!await saveSection('bot', { botToken: token, notifyChatId, botReceiverEnabled })) return;
    setBotToken('');
    setData(prev => ({ ...prev, botTokenSet: prev.botTokenSet || token !== '', notifyChatId, botReceiverEnabled }));
  };

  const saveCollectionsSettings = async () => {
    const value = collectionsPerMonthValue;
    if (!await saveSection('collections', { userCollectionsPerMonth: value })) return;
    // Show what was stored: a blank or out-of-range entry was normalised.
    setUserCollectionsPerMonth(String(value));
    setData(prev => ({ ...prev, userCollectionsPerMonth: value }));
  };

  const botSave = saveStatus.bot;
  const collectionsSave = saveStatus.collections;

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
          <button className={styles['hamburgerBtn']} onClick={() => setMobileMenuOpen(true)} title="Открыть меню" aria-label="Открыть меню"><Menu size={24} /></button>
          <h1 className={styles['title']}><Settings size={22} /> Настройки</h1>
        </div>

        <div className={styles['content']}>
          {/* Telegram Session Pool Section */}
          <section className={styles['section']}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <h2 className={styles['sectionTitle']}>Пул аккаунтов Telegram</h2>
              {!showAddSession && (
                <button
                  className={styles['btnPrimary']}
                  onClick={() => { setShowAddSession(true); void requestQrCode(); }}
                  style={{ padding: '6px 12px', fontSize: '0.8rem', borderRadius: '6px' }}
                >
                  <Plus size={14} /> Добавить
                </button>
              )}
            </div>

            <p className={styles['hint']}>
              Добавьте несколько аккаунтов, чтобы распределить запросы к диску, увеличить скорость и обойти rate лимиты Telegram.
            </p>

            {showAddSession && (
              <div style={{
                border: '1px dashed var(--neu-border)',
                borderRadius: '8px',
                padding: '16px',
                background: 'var(--neu-surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                boxShadow: 'var(--neu-shadow-tight)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.9rem', fontWeight: 600 }}>Подключение аккаунта</span>
                  <button className={styles['btnSecondary']} onClick={() => { setShowAddSession(false); resetAddForm(); }} style={{ padding: '2px 4px', border: 0 }} title="Закрыть" aria-label="Закрыть подключение аккаунта">
                    <X size={16} />
                  </button>
                </div>

                {addError && <div className={styles['errorBox']} style={{ margin: 0 }}><AlertCircle size={14} /> {addError}</div>}

                {addStep === "phone" && (
                  <>
                    <div className={styles['modeSwitch']} style={{ marginBottom: '8px' }}>
                      <button
                        type="button"
                        className={`${styles['modeButton']} ${addAuthMode === "qr" ? styles['activeMode'] : ""}`}
                        onClick={() => { setAddAuthMode("qr"); requestQrCode(); }}
                      >
                        <QrCode size={14} /> QR
                      </button>
                      <button
                        type="button"
                        className={`${styles['modeButton']} ${addAuthMode === "phone" ? styles['activeMode'] : ""}`}
                        onClick={() => setAddAuthMode("phone")}
                      >
                        <PhoneCall size={14} /> Телефон
                      </button>
                    </div>

                    {addAuthMode === "qr" && (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                        {qrImage ? (
                          <img src={qrImage} alt="QR Code" style={{ border: '4px solid white', borderRadius: '8px' }} />
                        ) : (
                          <div style={{ width: '120px', height: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--neu-border)', borderRadius: '8px', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            {addLoading ? 'Генерация...' : 'QR'}
                          </div>
                        )}
                        {qrExpiresAt > 0 && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                            Действует до {new Date(qrExpiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                          </div>
                        )}
                        <button className={styles['btnSecondary']} onClick={requestQrCode} disabled={addLoading} style={{ fontSize: '0.8rem', padding: '6px 12px' }}>
                          <RefreshCw size={12} className={addLoading ? styles['spin'] : ''} /> Обновить QR
                        </button>
                      </div>
                    )}

                    {addAuthMode === "phone" && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <input
                          className={styles['input']}
                          type="text"
                          placeholder="+79001234567"
                          value={addPhone}
                          onChange={e => setAddPhone(e.target.value)}
                          disabled={addLoading}
                        />
                        <button className={styles['btnPrimary']} onClick={requestPhoneCode} disabled={addLoading || !addPhone} style={{ fontSize: '0.85rem', width: '100%', justifyContent: 'center' }}>
                          {addLoading ? 'Отправка...' : 'Отправить код'}
                        </button>
                      </div>
                    )}
                  </>
                )}

                {addStep === "code" && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {addDeliveryMessage && <p className={styles['hint']}>{addDeliveryMessage}</p>}
                    <input
                      className={styles['input']}
                      type="text"
                      placeholder="Код из Telegram"
                      value={addCode}
                      onChange={e => setAddCode(e.target.value)}
                      disabled={addLoading}
                    />
                    <button className={styles['btnPrimary']} onClick={submitCode} disabled={addLoading || !addCode} style={{ fontSize: '0.85rem', width: '100%', justifyContent: 'center' }}>
                      {addLoading ? 'Проверка...' : 'Войти'}
                    </button>
                  </div>
                )}

                {addStep === "password" && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <p className={styles['hint']}>Введите пароль двухэтапной проверки (2FA)</p>
                    <input
                      className={styles['input']}
                      type="password"
                      placeholder="Пароль 2FA"
                      value={addPassword}
                      onChange={e => setAddPassword(e.target.value)}
                      disabled={addLoading}
                    />
                    <button className={styles['btnPrimary']} onClick={submitPassword} disabled={addLoading || !addPassword} style={{ fontSize: '0.85rem', width: '100%', justifyContent: 'center' }}>
                      {addLoading ? 'Проверка...' : 'Разблокировать'}
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className={styles['groupResetList']}>
              {sessions.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '16px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                  Нет подключенных аккаунтов. Добавьте хотя бы один аккаунт для работы диска.
                </div>
              ) : (
                sessions.map(s => {
                  const now = Date.now();
                  const remainingFloodSec = Math.ceil(Math.max(0, s.floodedUntil - now) / 1000);
                  const isFlooded = remainingFloodSec > 0;
                  const isPaused = s.status === 'paused';
                  const isInvalid = s.status === 'invalid';

                  let statusText = "Активен";
                  let badgeStyle = { background: 'color-mix(in srgb, #4caf50 15%, transparent)', color: '#4caf50', border: '1px solid #4caf50' };

                  if (isPaused) {
                    statusText = "Пауза";
                    badgeStyle = { background: 'color-mix(in srgb, #ff9800 15%, transparent)', color: '#ff9800', border: '1px solid #ff9800' };
                  } else if (isFlooded) {
                    statusText = `Лимит (${remainingFloodSec}с)`;
                    badgeStyle = { background: 'color-mix(in srgb, #f44336 15%, transparent)', color: '#f44336', border: '1px solid #f44336' };
                  } else if (isInvalid) {
                    statusText = "Мертвая сессия";
                    badgeStyle = { background: 'color-mix(in srgb, #7e57c2 15%, transparent)', color: '#7e57c2', border: '1px solid #7e57c2' };
                  }

                  const name = s.username ? `@${s.username}` : (s.firstName ? `${s.firstName} ${s.lastName || ''}`.trim() : 'Аккаунт');

                  return (
                    <div key={s.id} className={styles['groupResetRow']} style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px', padding: '14px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                          <span style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-main)' }}>{name}</span>
                          {s.phoneNumber && <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>({s.phoneNumber})</span>}
                          <span style={{
                            fontSize: '0.75rem',
                            padding: '1px 8px',
                            borderRadius: '99px',
                            fontWeight: 500,
                            ...badgeStyle
                          }}>{statusText}</span>
                        </div>

                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            className={styles['btnSecondary']}
                            onClick={() => toggleSessionPause(s)}
                            title={isPaused ? "Возобновить" : "Временно отправить отдыхать"}
                            aria-label={isPaused ? `Возобновить аккаунт ${name}` : `Поставить аккаунт ${name} на паузу`}
                            style={{ padding: '6px' }}
                          >
                            {isPaused ? <Play size={14} /> : <Pause size={14} />}
                          </button>
                          <button
                            className={styles['btnDanger']}
                            onClick={() => deleteSession(s)}
                            title="Удалить из пула"
                            aria-label={`Удалить аккаунт ${name} из пула`}
                            style={{ padding: '6px' }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>

                      {/* Client metrics stats */}
                      <div style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(4, 1fr)',
                        gap: '8px',
                        background: 'color-mix(in srgb, var(--neu-bg) 60%, transparent)',
                        padding: '8px 12px',
                        borderRadius: '6px',
                        fontSize: '0.78rem',
                        color: 'var(--text-muted)',
                        marginTop: '4px'
                      }}>
                        <div>Активно: <strong style={{ color: 'var(--text-main)' }}>{s.activeRequests}</strong></div>
                        <div>Успешно: <strong style={{ color: '#4caf50' }}>{s.successfulRequests}</strong></div>
                        <div>Ошибок: <strong style={{ color: '#f44336' }}>{s.failedRequests}</strong></div>
                        <div>Всего: <strong style={{ color: 'var(--text-main)' }}>{s.totalRequests}</strong></div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Original Telegram Bot settings */}
          <section className={styles['section']}>
            <h2 className={styles['sectionTitle']}>Настройки Telegram-бота</h2>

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

            {botSave.error && <div className={styles['errorBox']}><AlertCircle size={16} /> {botSave.error}</div>}

            <div className={styles['actions']}>
              <button className={styles['btnPrimary']} onClick={() => { void saveBotSettings(); }} disabled={botSave.saving}>
                {botSave.saving ? <Loader2 size={16} className={styles['spin']} /> : botSave.saved ? <CheckCircle2 size={16} /> : <Save size={16} />}
                {botSave.saving ? 'Сохранение…' : botSave.saved ? 'Сохранено' : 'Сохранить'}
              </button>
            </div>
          </section>

          <section className={styles['section']}>
            <h2 className={styles['sectionTitle']}>Подборки книг</h2>
            <p className={styles['hint']}>Пользователи сами создают подборки по своим темам — каждая подборка это запрос к AI.</p>

            <div className={styles['fieldGroup']}>
              <label className={styles['label']}>Подборок в месяц на пользователя</label>
              <input
                className={styles['input']}
                type="number"
                min={0}
                max={100}
                value={userCollectionsPerMonth}
                onChange={e => setUserCollectionsPerMonth(e.target.value)}
              />
              <p className={styles['hint']}>
                Сколько подборок один пользователь может создать за календарный месяц. По умолчанию 5, 0 — запретить создание.
                Счётчик обнуляется первого числа. На администраторов лимит не действует.
              </p>
            </div>

            {collectionsSave.error && <div className={styles['errorBox']}><AlertCircle size={16} /> {collectionsSave.error}</div>}

            <div className={styles['actions']}>
              <button className={styles['btnPrimary']} onClick={() => { void saveCollectionsSettings(); }} disabled={collectionsSave.saving}>
                {collectionsSave.saving ? <Loader2 size={16} className={styles['spin']} /> : collectionsSave.saved ? <CheckCircle2 size={16} /> : <Save size={16} />}
                {collectionsSave.saving ? 'Сохранение…' : collectionsSave.saved ? 'Сохранено' : 'Сохранить'}
              </button>
            </div>
          </section>

          {users.length > 0 && (
            <section className={styles['section']}>
              <h2 className={styles['sectionTitle']}>Управление пользователями</h2>
              <p className={styles['hint']}>Настройка ролей и доступных разделов (папок) для пользователей.</p>

              {userError && <div className={styles['errorBox']}><AlertCircle size={16} /> {userError}</div>}

              <div className={styles['groupResetList']}>
                {users.map(user => (
                  <div key={user.username} className={styles['groupResetRow']} style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div className={styles['groupResetInfo']}>
                        <span className={styles['groupResetName']}>{user.username}</span>
                        <span className={styles['groupResetRole']}>{user.role === 'admin' ? 'админ' : 'пользователь'}</span>
                      </div>
                      {editingUser !== user.username && (
                        <div style={{ display: 'flex', gap: '8px' }}>
                          <button className={styles['btnSecondary']} onClick={() => startEdit(user)} style={{ padding: '4px 8px', fontSize: '0.8rem' }}>Редактировать</button>
                          <button className={styles['btnDanger']} onClick={() => handleDeleteUser(user.username)} disabled={deletingUser === user.username} style={{ padding: '4px 8px', fontSize: '0.8rem' }}>Удалить</button>
                        </div>
                      )}
                    </div>

                    {editingUser === user.username ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '8px', padding: '12px', border: '1px dashed var(--neu-border)', borderRadius: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '0.85rem' }}>Роль:</span>
                          <select
                            value={editRole}
                            onChange={e => setEditRole(e.target.value as 'admin' | 'user')}
                            style={{
                              background: 'var(--neu-surface)',
                              border: '1px solid var(--neu-border)',
                              borderRadius: '6px',
                              padding: '4px 8px',
                              color: 'var(--md-sys-color-on-surface)'
                            }}
                          >
                            <option value="user">Пользователь (только чтение)</option>
                            <option value="admin">Администратор (полный доступ)</option>
                          </select>
                        </div>

                        <div className={styles['fieldGroup']}>
                          <label className={styles['label']}>Доступные вкладки</label>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '4px' }}>
                            {USER_SECTIONS.map(section => (
                              <label
                                key={section.id}
                                style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '0.85rem' }}
                              >
                                <input
                                  type="checkbox"
                                  checked={editSections.includes(section.id)}
                                  onChange={e => setEditSections(prev => e.target.checked
                                    ? [...prev, section.id]
                                    : prev.filter(id => id !== section.id))}
                                />
                                <span>{section.label}</span>
                              </label>
                            ))}
                          </div>
                          <p className={styles['hint']}>
                            Какие разделы видит пользователь в меню. Админские вкладки (бэкап, настройки, корзина, AI-аналитика) не выдаются никогда.
                            Если не отметить ни одной, пользователь войти сможет, но разделов не увидит.
                          </p>
                        </div>

                        <div className={styles['fieldGroup']}>
                          <label className={styles['label']}>Доступные диски</label>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '4px' }}>
                            {grantableGroups.map(group => (
                              <label
                                key={group.id}
                                style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '0.85rem' }}
                              >
                                <input
                                  type="checkbox"
                                  checked={editGroups.includes(group.id)}
                                  onChange={e => setEditGroups(prev => e.target.checked
                                    ? [...prev, group.id]
                                    : prev.filter(id => id !== group.id))}
                                />
                                <span>{group.name}{group.id === activeGroupId ? ' (основной)' : ''}</span>
                              </label>
                            ))}
                          </div>
                          <p className={styles['hint']}>
                            Какие диски доступны пользователю. Переключатель есть в «Библиотеке» и в «Моём диске»;
                            в избранном диск подписан у каждой строки. Разрешённые пути применяются внутри каждого диска.
                            Резервные группы не выдаются — это копия другого диска.
                          </p>
                          {/* Диск виден в «Библиотеке» (переключатель), в «Моём
                              диске» (переключатель) и в «Избранном» (подпись у
                              строки). Если не выдано ни одного из этих разделов,
                              выданные диски открыть негде, и по интерфейсу это
                              никак не видно — «Мои файлы» это личное
                              пространство, к дискам оно не относится.

                              Раньше здесь требовался именно «Мой диск»: до того,
                              как библиотека научилась работать с несколькими
                              дисками, переключатель был только там. */}
                          {editGroups.some(id => id !== activeGroupId)
                            && !DISK_AWARE_SECTIONS.some(section => editSections.includes(section)) && (
                            <div className={styles['errorBox']}>
                              <AlertCircle size={16} />
                              <span>
                                Отметьте «Библиотеку» или «Мой диск» — иначе выданные диски
                                пользователю негде открыть.
                              </span>
                            </div>
                          )}
                        </div>

                        <div className={styles['fieldGroup']}>
                          <label className={styles['label']}>Разрешенные пути</label>
                          <input
                            className={styles['input']}
                            type="text"
                            placeholder="Например: /Public, /Shared (через запятую)"
                            value={editAllowedPaths}
                            onChange={e => setEditAllowedPaths(e.target.value)}
                          />
                          <p className={styles['hint']}>Какие папки видны внутри разрешённых вкладок. Пустое поле или / — весь диск.</p>
                        </div>

                        <div className={styles['fieldGroup']}>
                          <label className={styles['label']}>Личное хранилище, ГиБ</label>
                          <input
                            className={styles['input']}
                            type="number"
                            min="0"
                            step="1"
                            placeholder={`По умолчанию ${Math.round(defaultQuotaBytes / GIB)}`}
                            value={editQuotaGib}
                            onChange={e => setEditQuotaGib(e.target.value)}
                          />
                          <p className={styles['hint']}>
                            {user.quota
                              ? `Занято ${formatSize(user.quota.usedBytes)} из ${formatSize(user.quota.limitBytes)}` +
                                (user.quota.trashBytes > 0 ? `, из них в корзине ${formatSize(user.quota.trashBytes)}` : '')
                              : 'Хранилище ещё не выделено — оно создаётся при первом открытии раздела «Мои файлы».'}
                            {' '}Пустое поле — не менять. Объём резервируется в группе целиком, поэтому число
                            влияет на то, сколько пользователей в неё поместится.
                          </p>
                        </div>

                        <div className={styles['fieldGroup']} style={{ marginTop: '8px' }}>
                          <label className={styles['toggleLabel']} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span>Разрешить делиться (ссылки)</span>
                            <button
                              className={`${styles['toggle']} ${editCanShare ? styles['toggleOn'] : ''}`}
                              onClick={() => setEditCanShare(v => !v)}
                              type="button"
                              role="switch"
                              aria-checked={editCanShare}
                            >
                              <span className={styles['toggleThumb']} />
                            </button>
                          </label>
                        </div>

                        <div className={styles['fieldGroup']} style={{ marginTop: '8px' }}>
                          <label className={styles['toggleLabel']} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span>Ограничить доступ к файлам (скрыть файлы)</span>
                            <button
                              className={`${styles['toggle']} ${editRestrictFiles ? styles['toggleOn'] : ''}`}
                              onClick={() => setEditRestrictFiles(v => !v)}
                              type="button"
                              role="switch"
                              aria-checked={editRestrictFiles}
                            >
                              <span className={styles['toggleThumb']} />
                            </button>
                          </label>
                        </div>

                        <div className={styles['fieldGroup']} style={{ marginTop: '8px' }}>
                          <label className={styles['toggleLabel']} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span>Ограничить доступ к папкам (скрыть папки)</span>
                            <button
                              className={`${styles['toggle']} ${editRestrictFolders ? styles['toggleOn'] : ''}`}
                              onClick={() => setEditRestrictFolders(v => !v)}
                              type="button"
                              role="switch"
                              aria-checked={editRestrictFolders}
                            >
                              <span className={styles['toggleThumb']} />
                            </button>
                          </label>
                        </div>

                        <div style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
                          <button
                            className={styles['btnPrimary']}
                            onClick={() => handleSaveUser(user.username)}
                            disabled={updatingUserId === user.username}
                            style={{ padding: '6px 12px', fontSize: '0.85rem' }}
                          >
                            {updatingUserId === user.username ? <Loader2 size={14} className={styles['spin']} /> : <Save size={14} />}
                            Сохранить
                          </button>
                          <button className={styles['btnSecondary']} onClick={() => setEditingUser(null)} style={{ padding: '6px 12px', fontSize: '0.85rem' }}>Отмена</button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '4px', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                        <span>Вкладки: <strong style={{ color: 'var(--text-main)' }}>{sectionLabels(user.allowed_sections)}</strong></span>
                        <span>Диски: <strong style={{ color: 'var(--text-main)' }}>{groupLabels(user.allowed_groups)}</strong></span>
                        <span>Пути: <strong style={{ color: 'var(--text-main)' }}>{user.allowed_paths || '(все)'}</strong></span>
                        <span>Поделиться: <strong style={{ color: user.can_share !== 0 ? 'var(--md-sys-color-primary)' : 'var(--md-sys-color-error)' }}>{user.can_share !== 0 ? 'да' : 'нет'}</strong></span>
                        <span>Файлы: <strong style={{ color: user.restrict_files === 1 ? 'var(--md-sys-color-error)' : 'var(--md-sys-color-primary)' }}>{user.restrict_files === 1 ? 'скрыты' : 'ок'}</strong></span>
                        <span>Папки: <strong style={{ color: user.restrict_folders === 1 ? 'var(--md-sys-color-error)' : 'var(--md-sys-color-primary)' }}>{user.restrict_folders === 1 ? 'скрыты' : 'ок'}</strong></span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className={styles['section']}>
            <h2 className={styles['sectionTitle']}>Сброс дисков</h2>
            <p className={styles['hint']}>Удаляет все сообщения из Telegram-группы и очищает локальный индекс. Действие необратимо.</p>

            {resetError && <div className={styles['errorBox']}><AlertCircle size={16} /> {resetError}</div>}

            <div className={styles['groupResetList']}>
              {groups.map(group => (
                <div key={group.id} className={styles['groupResetRow']}>
                  <div className={styles['groupResetInfo']}>
                    <span className={styles['groupResetName']}>{group.name}</span>
                    {/* The real role, in the backup page's words: every disk that
                        was not the active one used to read "резерв", the
                        secondary disks users browse included. */}
                    <span className={styles['groupResetRole']}>
                      {group.role === 'active' ? 'Активная' : group.role === 'backup' ? 'Резервная' : 'Вторичная'}
                    </span>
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

          <section className={styles['section']}>
            <h2 className={styles['sectionTitle']}>Завершить сессию Telegram</h2>
            <p className={styles['hint']}>Удаляет сохранённую сессию Telegram и cookie авторизации. После этого потребуется заново войти через страницу настройки. Чтобы просто выйти из приложения, нажмите «Выйти» в боковом меню.</p>

            {logoutError && <div className={styles['errorBox']}><AlertCircle size={16} /> {logoutError}</div>}

            {logoutConfirm ? (
              <div className={styles['groupResetConfirm']}>
                <span className={styles['groupResetConfirmText']}>Вы уверены?</span>
                <button
                  className={styles['btnDanger']}
                  onClick={logout}
                  disabled={loggingOut}
                >
                  {loggingOut ? <Loader2 size={14} className={styles['spin']} /> : <Trash2 size={14} />}
                  Да, завершить
                </button>
                <button className={styles['btnSecondary']} onClick={() => setLogoutConfirm(false)}>Отмена</button>
              </div>
            ) : (
              <button
                className={styles['btnDanger']}
                onClick={() => setLogoutConfirm(true)}
                disabled={loggingOut}
              >
                <Trash2 size={14} />
                Завершить сессию
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
