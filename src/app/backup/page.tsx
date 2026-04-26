"use client";

import { useEffect, useState } from "react";
import { Shield, Play, CheckCircle2, XCircle, Loader2, AlertCircle, Plus, Trash2, Edit2, Check, X, Pause, RotateCcw, ChevronDown, ChevronUp, Menu, RefreshCw, Activity, FileText } from "lucide-react";
import styles from "./page.module.css";
import type { GroupConfig, GroupsConfig } from "@/lib/groups/types";
import Sidebar from "@/components/Sidebar";

interface SkippedFile { filename: string; path: string; reason: string; }
interface FailedFile { filename: string; path: string; reason: string; }
interface TargetProgress { groupId: string; copied: number; skipped: number; failed: number; status: string; }

interface HealthStatus {
  healthy: boolean;
  botReceiver: { enabled: boolean; configured: boolean; offset: number | null; stateFileExists: boolean };
  notifications: { configured: boolean; botTokenPresent: boolean; chatIdPresent: boolean };
  checkedAt: string;
}

interface BackupState {
  status: "idle" | "running" | "paused" | "interrupted" | "completed" | "failed";
  sourceGroupId?: string;
  targetGroupIds?: string[];
  startedAt?: number;
  total: number;
  copied: number;
  skipped: number;
  failed: number;
  lastProcessedIndex?: number;
  currentFile?: string;
  nextAllowedAt?: number;
  errors?: string[];
  skippedFiles?: SkippedFile[];
  failedFiles?: FailedFile[];
  targets?: TargetProgress[];
}

export default function BackupPage() {
  const [groups, setGroups] = useState<GroupConfig[]>([]);
  const [backupState, setBackupState] = useState<BackupState>({ status: "idle", total: 0, copied: 0, skipped: 0, failed: 0 });
  const [sourceId, setSourceId] = useState("");
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [rebuildingIndex, setRebuildingIndex] = useState(false);
  const [recoveryStep, setRecoveryStep] = useState<1 | 2 | 3>(1);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [error, setError] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);

  // Upload logs
  interface LogEntry { ts: string; level: string; message: string; meta?: Record<string, unknown> }
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [logLevel, setLogLevel] = useState("");
  const [logLoading, setLogLoading] = useState(false);
  const [logOpen, setLogOpen] = useState(false);

  // Modals
  const [skippedModalOpen, setSkippedModalOpen] = useState(false);
  const [failedModalOpen, setFailedModalOpen] = useState(false);

  // Group management state
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [newGroupId, setNewGroupId] = useState("");
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupRole, setNewGroupRole] = useState<GroupConfig["role"]>("secondary");
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState<GroupConfig["role"]>("secondary");
  const [saving, setSaving] = useState(false);

  const fetchLogs = async (level = logLevel) => {
    setLogLoading(true);
    try {
      const url = level ? `/api/upload-log?level=${level}` : "/api/upload-log";
      const res = await fetch(url);
      const data = await res.json();
      setLogEntries(data.entries || []);
    } catch {
      setLogEntries([]);
    } finally {
      setLogLoading(false);
    }
  };

  const fetchHealth = async () => {
    setHealthLoading(true);
    try {
      const res = await fetch("/api/health");
      const data: HealthStatus = await res.json();
      setHealth(data);
    } catch {
      setHealth(null);
    } finally {
      setHealthLoading(false);
    }
  };

  const fetchGroups = async () => {
    const res = await fetch("/api/groups");
    const data: GroupsConfig = await res.json();
    setGroups(data.groups || []);
  };

  const fetchStatus = async () => {
    const res = await fetch("/api/backup/status");
    const data: BackupState = await res.json();
    setBackupState(data);
  };

  useEffect(() => {
    fetchGroups();
    fetchStatus();
    fetchHealth();
  }, []);

  useEffect(() => {
    if (backupState.status !== "running") return;
    const interval = setInterval(fetchStatus, 2000);
    return () => clearInterval(interval);
  }, [backupState.status]);

  useEffect(() => {
    const active = groups.find(g => g.role === "active");
    const backup = groups.find(g => g.role === "backup");
    if (active && !sourceId) setSourceId(active.id);
    if (backup && targetIds.length === 0) setTargetIds([backup.id]);
  }, [groups]);

  const saveGroups = async (updated: GroupConfig[]) => {
    setSaving(true);
    try {
      await fetch("/api/groups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ groups: updated }) });
      setGroups(updated);
    } catch (e: any) { setError(e.message); }
    finally { setSaving(false); }
  };

  const addGroup = async () => {
    if (!newGroupId.trim() || !newGroupName.trim()) return;
    let updated = [...groups];
    if (newGroupRole === "active") updated = updated.map(g => g.role === "active" ? { ...g, role: "secondary" as const } : g);
    updated.push({ id: newGroupId.trim(), name: newGroupName.trim(), role: newGroupRole });
    await saveGroups(updated);
    setNewGroupId(""); setNewGroupName(""); setNewGroupRole("secondary"); setShowAddGroup(false);
  };

  const deleteGroup = async (id: string) => {
    const group = groups.find(g => g.id === id);
    if (group?.role === "active") { setError("Нельзя удалить активную группу."); return; }
    await saveGroups(groups.filter(g => g.id !== id));
  };

  const startEdit = (g: GroupConfig) => { setEditingGroup(g.id); setEditName(g.name); setEditRole(g.role); };

  const saveEdit = async () => {
    if (!editingGroup) return;
    const updated = groups.map(g => {
      if (g.id === editingGroup) return { ...g, name: editName, role: editRole };
      if (editRole === "active" && g.role === "active") return { ...g, role: "secondary" as const };
      return g;
    });
    await saveGroups(updated);
    setEditingGroup(null);
  };

  const toggleTarget = (id: string) => {
    setTargetIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const startBackup = async () => {
    if (!sourceId || targetIds.length === 0) return;
    setError("");
    setStarting(true);
    try {
      const res = await fetch("/api/backup/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceGroupId: sourceId, targetGroupIds: targetIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      await fetchStatus();
    } catch (e: any) { setError(e.message); }
    finally { setStarting(false); }
  };

  const rebuildIndex = async () => {
    setError('');
    setRecoveryMessage('');
    setRebuildingIndex(true);
    try {
      const res = await fetch('/api/disk-index?action=rebuild', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to rebuild index');
      setRecoveryMessage(`Index rebuilt successfully (${data.buckets ?? 0} buckets).`);
      setRecoveryStep(3);
      await Promise.all([fetchStatus(), fetchGroups()]);
    } catch (e: any) {
      setError(e.message);
      setRecoveryStep(2);
    } finally {
      setRebuildingIndex(false);
    }
  };

  const pauseBackup = async () => {
    setPausing(true);
    try {
      await fetch("/api/backup/pause", { method: "POST" });
      await fetchStatus();
    } catch (e: any) { setError(e.message); }
    finally { setPausing(false); }
  };

  const isResumable = backupState.status === "paused" || backupState.status === "interrupted";
  const canStart = sourceId && targetIds.length > 0 && backupState.status !== "running" && !starting;

  const progress = backupState.total > 0
    ? Math.round(((backupState.copied + backupState.skipped + backupState.failed) / backupState.total) * 100)
    : 0;

  const rateLimitWaitSec = backupState.nextAllowedAt && backupState.nextAllowedAt > Date.now()
    ? Math.ceil((backupState.nextAllowedAt - Date.now()) / 1000)
    : 0;

  const roleLabel = (role: GroupConfig["role"]) => role === "active" ? "Активная" : role === "backup" ? "Резервная" : "Вторичная";
  const roleBadgeClass = (role: GroupConfig["role"]) => role === "active" ? styles.badgeActive : role === "backup" ? styles.badgeBackup : styles.badgeSecondary;

  const groupName = (id: string) => groups.find(g => g.id === id)?.name || id;

  return (
    <div className={styles.container}>
      <Sidebar
        collapsed={sidebarCollapsed}
        onCollapse={setSidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        activePage="backup"
      />

      <div className={styles.main}>
        <div className={styles.header}>
          <button className={styles.hamburgerBtn} onClick={() => setMobileMenuOpen(true)}><Menu size={24} /></button>
          <h1 className={styles.title}><Shield size={22} /> Резервное копирование</h1>
        </div>

        <div className={styles.content}>
          {/* System Health */}
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2><Activity size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />Состояние системы</h2>
              <button className={styles.healthRefreshBtn} onClick={fetchHealth} disabled={healthLoading} title="Обновить">
                {healthLoading ? <Loader2 size={16} className={styles.spin} /> : <RefreshCw size={16} />}
              </button>
            </div>

            {health ? (
              <div className={styles.healthGrid}>
                <div className={styles.healthCard}>
                  <div className={styles.healthCardTitle}>Приём файлов ботом</div>
                  <div className={styles.healthRow}>
                    <span>Включён</span>
                    <span className={`${styles.statusDot} ${health.botReceiver.enabled ? styles.statusDotOk : styles.statusDotWarn}`} />
                  </div>
                  <div className={styles.healthRow}>
                    <span>Токен настроен</span>
                    <span className={`${styles.statusDot} ${health.botReceiver.configured ? styles.statusDotOk : styles.statusDotErr}`} />
                  </div>
                  <div className={styles.healthRow}>
                    <span>Файл состояния</span>
                    <span className={`${styles.statusDot} ${health.botReceiver.stateFileExists ? styles.statusDotOk : styles.statusDotWarn}`} />
                  </div>
                  {health.botReceiver.offset !== null && (
                    <div className={styles.healthRow}>
                      <span>Последний offset</span>
                      <span>{health.botReceiver.offset}</span>
                    </div>
                  )}
                </div>

                <div className={styles.healthCard}>
                  <div className={styles.healthCardTitle}>Уведомления</div>
                  <div className={styles.healthRow}>
                    <span>Токен бота</span>
                    <span className={`${styles.statusDot} ${health.notifications.botTokenPresent ? styles.statusDotOk : styles.statusDotErr}`} />
                  </div>
                  <div className={styles.healthRow}>
                    <span>ID чата уведомлений</span>
                    <span className={`${styles.statusDot} ${health.notifications.chatIdPresent ? styles.statusDotOk : styles.statusDotErr}`} />
                  </div>
                  <div className={styles.healthRow}>
                    <span>Пайплайн готов</span>
                    <span className={`${styles.statusDot} ${health.notifications.configured ? styles.statusDotOk : styles.statusDotErr}`} />
                  </div>
                  <div className={styles.healthRow}>
                    <span>Проверено в</span>
                    <span>{new Date(health.checkedAt).toLocaleTimeString()}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className={styles.empty}>
                {healthLoading ? <Loader2 size={16} className={styles.spin} /> : 'Не удалось загрузить состояние системы.'}
              </div>
            )}
          </section>

          {/* Groups Management */}
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2>Мастер восстановления</h2>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className={styles.btnSecondary} onClick={() => setRecoveryStep(1)}>
                  Шаг {recoveryStep} из 3
                </button>
                <button className={styles.addBtn} onClick={rebuildIndex} disabled={rebuildingIndex}>
                  {rebuildingIndex ? <Loader2 size={16} className={styles.spin} /> : <RotateCcw size={16} />} Перестроить индекс
                </button>
              </div>
            </div>

            <div className={styles.recoveryWizard}>
              <div className={`${styles.recoveryStep} ${recoveryStep >= 1 ? styles.recoveryStepActive : ''}`}>
                <div className={styles.recoveryStepBadge}>1</div>
                <div>
                  <h3>Проверить группы</h3>
                  <p>Убедитесь, что активная исходная группа задана и есть хотя бы одна резервная цель.</p>
                </div>
              </div>
              <div className={`${styles.recoveryStep} ${recoveryStep >= 2 ? styles.recoveryStepActive : ''}`}>
                <div className={styles.recoveryStepBadge}>2</div>
                <div>
                  <h3>Перестроить индекс</h3>
                  <p>Сканировать историю Telegram и восстановить SQLite-индекс из сообщений.</p>
                </div>
              </div>
              <div className={`${styles.recoveryStep} ${recoveryStep >= 3 ? styles.recoveryStepActive : ''}`}>
                <div className={styles.recoveryStepBadge}>3</div>
                <div>
                  <h3>Проверить результат</h3>
                  <p>Убедитесь, что индекс снова доступен и статус резервного копирования в норме.</p>
                </div>
              </div>
            </div>

            {recoveryMessage && <div className={styles.recoveryInfo}>{recoveryMessage}</div>}
            {error && <div className={styles.errorBox}><AlertCircle size={16} /> {error}</div>}
          </section>

          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2>Группы</h2>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className={styles.addBtn} onClick={() => setShowAddGroup(v => !v)}>
                  <Plus size={16} /> Добавить группу
                </button>
              </div>
            </div>

            {showAddGroup && (
              <div className={styles.addGroupForm}>
                <input className={styles.input} placeholder="ID группы (например, -1001234567890)" value={newGroupId} onChange={e => setNewGroupId(e.target.value)} />
                <input className={styles.input} placeholder="Отображаемое имя" value={newGroupName} onChange={e => setNewGroupName(e.target.value)} />
                <select className={styles.select} value={newGroupRole} onChange={e => setNewGroupRole(e.target.value as GroupConfig["role"])}>
                  <option value="active">Активная</option>
                  <option value="backup">Резервная</option>
                  <option value="secondary">Вторичная</option>
                </select>
                <button className={styles.btnPrimary} onClick={addGroup} disabled={saving}>
                  {saving ? <Loader2 size={16} className={styles.spin} /> : <Check size={16} />} Сохранить
                </button>
                <button className={styles.btnSecondary} onClick={() => setShowAddGroup(false)}><X size={16} /> Отмена</button>
              </div>
            )}

            <div className={styles.groupList}>
              {groups.map(g => (
                <div key={g.id} className={styles.groupRow}>
                  {editingGroup === g.id ? (
                    <>
                      <input className={styles.inputInline} value={editName} onChange={e => setEditName(e.target.value)} />
                      <select className={styles.selectInline} value={editRole} onChange={e => setEditRole(e.target.value as GroupConfig["role"])}>
                        <option value="active">Активная</option>
                        <option value="backup">Резервная</option>
                        <option value="secondary">Вторичная</option>
                      </select>
                      <button className={styles.iconBtn} onClick={saveEdit} disabled={saving}><Check size={16} /></button>
                      <button className={styles.iconBtn} onClick={() => setEditingGroup(null)}><X size={16} /></button>
                    </>
                  ) : (
                    <>
                      <span className={styles.groupName}>{g.name}</span>
                      <span className={styles.groupId}>{g.id}</span>
                      <span className={`${styles.badge} ${roleBadgeClass(g.role)}`}>{roleLabel(g.role)}</span>
                      <button className={styles.iconBtn} onClick={() => startEdit(g)} title="Редактировать"><Edit2 size={15} /></button>
                      <button className={styles.iconBtn} onClick={() => deleteGroup(g.id)} title="Удалить"><Trash2 size={15} /></button>
                    </>
                  )}
                </div>
              ))}
              {groups.length === 0 && <p className={styles.empty}>Группы не настроены. Добавьте выше.</p>}
            </div>
          </section>

          {/* Backup Runner */}
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Запуск резервного копирования</h2>
            <div className={styles.backupForm}>
              <div className={styles.formRow}>
                <label>Исходная группа</label>
                <select className={styles.select} value={sourceId} onChange={e => setSourceId(e.target.value)}>
                  <option value="">— select —</option>
                  {groups.map(g => <option key={g.id} value={g.id}>{g.name} ({roleLabel(g.role)})</option>)}
                </select>
              </div>
              <div className={styles.formRow}>
                <label>Целевые группы (выберите одну или несколько)</label>
                <div className={styles.checkboxGroup}>
                  {groups.filter(g => g.id !== sourceId).map(g => (
                    <label key={g.id} className={styles.checkboxLabel}>
                      <input
                        type="checkbox"
                        checked={targetIds.includes(g.id)}
                        onChange={() => toggleTarget(g.id)}
                        disabled={backupState.status === "running"}
                      />
                      <span>{g.name}</span>
                      <span className={`${styles.badge} ${roleBadgeClass(g.role)}`}>{roleLabel(g.role)}</span>
                    </label>
                  ))}
                  {groups.filter(g => g.id !== sourceId).length === 0 && (
                    <span className={styles.empty}>Добавьте ещё группы выше</span>
                  )}
                </div>
              </div>

              <div className={styles.backupActions}>
                {backupState.status === "running" ? (
                  <button className={styles.btnWarning} onClick={pauseBackup} disabled={pausing}>
                    {pausing ? <Loader2 size={16} className={styles.spin} /> : <Pause size={16} />} Пауза
                  </button>
                ) : isResumable ? (
                  <button className={styles.btnPrimary} onClick={startBackup} disabled={!canStart || starting}>
                    {starting ? <Loader2 size={16} className={styles.spin} /> : <RotateCcw size={16} />} Продолжить
                  </button>
                ) : (
                  <button className={styles.btnPrimary} onClick={startBackup} disabled={!canStart}>
                    {starting ? <Loader2 size={16} className={styles.spin} /> : <Play size={16} />} Запустить резервное копирование
                  </button>
                )}
              </div>
            </div>

            {error && <div className={styles.errorBox}><AlertCircle size={16} /> {error}</div>}

            {backupState.status !== "idle" && (
              <div className={styles.progressBox}>
                <div className={styles.progressHeader}>
                  {backupState.status === "running" && <><Loader2 size={16} className={styles.spin} /> Резервное копирование выполняется</>}
                  {backupState.status === "paused" && <><Pause size={16} /> Приостановлено — обработано {backupState.lastProcessedIndex ?? 0} из {backupState.total}</>}
                  {backupState.status === "interrupted" && <><AlertCircle size={16} className={styles.iconError} /> Прервано — нажмите «Продолжить»</>}
                  {backupState.status === "completed" && <><CheckCircle2 size={16} className={styles.iconSuccess} /> Резервное копирование завершено</>}
                  {backupState.status === "failed" && <><XCircle size={16} className={styles.iconError} /> Резервное копирование не удалось</>}
                </div>

                {rateLimitWaitSec > 0 && (
                  <div className={styles.rateLimitBanner}>
                    <Loader2 size={14} className={styles.spin} /> Ограничение запросов — ожидание {rateLimitWaitSec}с...
                  </div>
                )}

                <div className={styles.progressBarBg}>
                  <div className={styles.progressBarFill} style={{ width: `${progress}%` }} />
                </div>
                <div className={styles.progressStats}>
                  <span>Всего: {backupState.total}</span>
                  <span className={styles.statCopied}>Скопировано: {backupState.copied}</span>
                  <button
                    className={`${styles.statSkipped} ${styles.statBtn}`}
                    onClick={() => backupState.skipped > 0 && setSkippedModalOpen(true)}
                    disabled={backupState.skipped === 0}
                  >
                    Пропущено: {backupState.skipped}
                  </button>
                  {backupState.failed > 0 && (
                    <button
                      className={`${styles.statFailed} ${styles.statBtn}`}
                      onClick={() => setFailedModalOpen(true)}
                    >
                      Ошибок: {backupState.failed}
                    </button>
                  )}
                  <span>{progress}%</span>
                </div>

                {backupState.currentFile && backupState.status === "running" && (
                  <div className={styles.currentFile}>
                    <Loader2 size={14} className={styles.spin} /> {backupState.currentFile}
                  </div>
                )}

                {/* Per-target progress */}
                {backupState.targets && backupState.targets.length > 1 && (
                  <div className={styles.targetList}>
                    {backupState.targets.map(t => (
                      <div key={t.groupId} className={styles.targetRow}>
                        <span className={styles.targetName}>{groupName(t.groupId)}</span>
                        <span className={styles.statCopied}>+{t.copied}</span>
                        <span className={styles.statSkipped}>~{t.skipped}</span>
                        {t.failed > 0 && <span className={styles.statFailed}>✗{t.failed}</span>}
                        <span className={`${styles.badge} ${t.status === 'completed' ? styles.badgeActive : t.status === 'running' ? styles.badgeBackup : styles.badgeSecondary}`}>
                          {t.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
          {/* Upload Logs */}
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2><FileText size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />Логи загрузок</h2>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <select
                  className={styles.selectInline}
                  value={logLevel}
                  onChange={e => { setLogLevel(e.target.value); if (logOpen) fetchLogs(e.target.value); }}
                >
                  <option value="">Все уровни</option>
                  <option value="error">Ошибка</option>
                  <option value="warn">Предупреждение</option>
                  <option value="info">Инфо</option>
                </select>
                <button className={styles.healthRefreshBtn} onClick={() => fetchLogs(logLevel)} disabled={logLoading} title="Обновить">
                  {logLoading ? <Loader2 size={16} className={styles.spin} /> : <RefreshCw size={16} />}
                </button>
                <button className={styles.addBtn} onClick={() => { if (!logOpen) fetchLogs(logLevel); setLogOpen(v => !v); }}>
                  {logOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />} {logOpen ? 'Скрыть' : 'Показать'}
                </button>
              </div>
            </div>

            {logOpen && (
              <div className={styles.logList}>
                {logLoading && <div className={styles.empty}><Loader2 size={14} className={styles.spin} /> Loading…</div>}
                {!logLoading && logEntries.length === 0 && <div className={styles.empty}>Нет записей в логе.</div>}
                {!logLoading && logEntries.map((e, i) => (
                  <div key={i} className={`${styles.logRow} ${styles[`logLevel_${e.level}`] ?? ''}`}>
                    <span className={styles.logTs}>{new Date(e.ts).toLocaleString()}</span>
                    <span className={`${styles.logBadge} ${styles[`logBadge_${e.level}`] ?? ''}`}>{e.level}</span>
                    <span className={styles.logMsg}>{e.message}</span>
                    {e.meta && <span className={styles.logMeta}>{JSON.stringify(e.meta)}</span>}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Skipped files modal */}
      {skippedModalOpen && (
        <div className={styles.modalOverlay} onClick={() => setSkippedModalOpen(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3>Пропущенные файлы ({backupState.skippedFiles?.length ?? 0})</h3>
              <button className={styles.iconBtn} onClick={() => setSkippedModalOpen(false)}><X size={18} /></button>
            </div>
            <div className={styles.modalBody}>
              {backupState.skippedFiles?.map((f, i) => (
                <div key={i} className={styles.fileRow}>
                  <span className={styles.fileName}>{f.path === '/' ? '' : f.path + '/'}{f.filename}</span>
                  <span className={styles.fileReason}>{f.reason}</span>
                </div>
              ))}
              {!backupState.skippedFiles?.length && <p className={styles.empty}>Нет пропущенных файлов.</p>}
            </div>
          </div>
        </div>
      )}

      {/* Failed files modal */}
      {failedModalOpen && (
        <div className={styles.modalOverlay} onClick={() => setFailedModalOpen(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3>Файлы с ошибками ({backupState.failedFiles?.length ?? 0})</h3>
              <button className={styles.iconBtn} onClick={() => setFailedModalOpen(false)}><X size={18} /></button>
            </div>
            <div className={styles.modalBody}>
              {backupState.failedFiles?.map((f, i) => (
                <div key={i} className={styles.fileRow}>
                  <span className={styles.fileName}>{f.path === '/' ? '' : f.path + '/'}{f.filename}</span>
                  <span className={styles.fileReason}>{f.reason}</span>
                </div>
              ))}
              {!backupState.failedFiles?.length && <p className={styles.empty}>Нет файлов с ошибками.</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
