"use client";

import { useEffect, useState } from "react";
import { Shield, Play, CheckCircle2, XCircle, Loader2, AlertCircle, Plus, Trash2, Edit2, Check, X, Pause, RotateCcw, ChevronDown, ChevronUp, Menu } from "lucide-react";
import styles from "./page.module.css";
import type { GroupConfig, GroupsConfig } from "@/lib/groups/types";
import Sidebar from "@/components/Sidebar";

interface SkippedFile { filename: string; path: string; reason: string; }
interface FailedFile { filename: string; path: string; reason: string; }
interface TargetProgress { groupId: string; copied: number; skipped: number; failed: number; status: string; }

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
  const [error, setError] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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
    if (group?.role === "active") { setError("Cannot delete the active group."); return; }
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

  const roleLabel = (role: GroupConfig["role"]) => role === "active" ? "Active" : role === "backup" ? "Backup" : "Secondary";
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
          <h1 className={styles.title}><Shield size={22} /> Backup</h1>
        </div>

        <div className={styles.content}>
          {/* Groups Management */}
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2>Groups</h2>
              <button className={styles.addBtn} onClick={() => setShowAddGroup(v => !v)}>
                <Plus size={16} /> Add Group
              </button>
            </div>

            {showAddGroup && (
              <div className={styles.addGroupForm}>
                <input className={styles.input} placeholder="Group ID (e.g. -1001234567890)" value={newGroupId} onChange={e => setNewGroupId(e.target.value)} />
                <input className={styles.input} placeholder="Display name" value={newGroupName} onChange={e => setNewGroupName(e.target.value)} />
                <select className={styles.select} value={newGroupRole} onChange={e => setNewGroupRole(e.target.value as GroupConfig["role"])}>
                  <option value="active">Active</option>
                  <option value="backup">Backup</option>
                  <option value="secondary">Secondary</option>
                </select>
                <button className={styles.btnPrimary} onClick={addGroup} disabled={saving}>
                  {saving ? <Loader2 size={16} className={styles.spin} /> : <Check size={16} />} Save
                </button>
                <button className={styles.btnSecondary} onClick={() => setShowAddGroup(false)}><X size={16} /> Cancel</button>
              </div>
            )}

            <div className={styles.groupList}>
              {groups.map(g => (
                <div key={g.id} className={styles.groupRow}>
                  {editingGroup === g.id ? (
                    <>
                      <input className={styles.inputInline} value={editName} onChange={e => setEditName(e.target.value)} />
                      <select className={styles.selectInline} value={editRole} onChange={e => setEditRole(e.target.value as GroupConfig["role"])}>
                        <option value="active">Active</option>
                        <option value="backup">Backup</option>
                        <option value="secondary">Secondary</option>
                      </select>
                      <button className={styles.iconBtn} onClick={saveEdit} disabled={saving}><Check size={16} /></button>
                      <button className={styles.iconBtn} onClick={() => setEditingGroup(null)}><X size={16} /></button>
                    </>
                  ) : (
                    <>
                      <span className={styles.groupName}>{g.name}</span>
                      <span className={styles.groupId}>{g.id}</span>
                      <span className={`${styles.badge} ${roleBadgeClass(g.role)}`}>{roleLabel(g.role)}</span>
                      <button className={styles.iconBtn} onClick={() => startEdit(g)} title="Edit"><Edit2 size={15} /></button>
                      <button className={styles.iconBtn} onClick={() => deleteGroup(g.id)} title="Delete"><Trash2 size={15} /></button>
                    </>
                  )}
                </div>
              ))}
              {groups.length === 0 && <p className={styles.empty}>No groups configured. Add one above.</p>}
            </div>
          </section>

          {/* Backup Runner */}
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Run Backup</h2>
            <div className={styles.backupForm}>
              <div className={styles.formRow}>
                <label>Source group</label>
                <select className={styles.select} value={sourceId} onChange={e => setSourceId(e.target.value)}>
                  <option value="">— select —</option>
                  {groups.map(g => <option key={g.id} value={g.id}>{g.name} ({roleLabel(g.role)})</option>)}
                </select>
              </div>
              <div className={styles.formRow}>
                <label>Target groups (select one or more)</label>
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
                    <span className={styles.empty}>Add more groups above</span>
                  )}
                </div>
              </div>

              <div className={styles.backupActions}>
                {backupState.status === "running" ? (
                  <button className={styles.btnWarning} onClick={pauseBackup} disabled={pausing}>
                    {pausing ? <Loader2 size={16} className={styles.spin} /> : <Pause size={16} />} Pause
                  </button>
                ) : isResumable ? (
                  <button className={styles.btnPrimary} onClick={startBackup} disabled={!canStart || starting}>
                    {starting ? <Loader2 size={16} className={styles.spin} /> : <RotateCcw size={16} />} Resume
                  </button>
                ) : (
                  <button className={styles.btnPrimary} onClick={startBackup} disabled={!canStart}>
                    {starting ? <Loader2 size={16} className={styles.spin} /> : <Play size={16} />} Start Backup
                  </button>
                )}
              </div>
            </div>

            {error && <div className={styles.errorBox}><AlertCircle size={16} /> {error}</div>}

            {backupState.status !== "idle" && (
              <div className={styles.progressBox}>
                <div className={styles.progressHeader}>
                  {backupState.status === "running" && <><Loader2 size={16} className={styles.spin} /> Backup in progress</>}
                  {backupState.status === "paused" && <><Pause size={16} /> Paused — {backupState.lastProcessedIndex ?? 0} of {backupState.total} processed</>}
                  {backupState.status === "interrupted" && <><AlertCircle size={16} className={styles.iconError} /> Interrupted — click Resume to continue</>}
                  {backupState.status === "completed" && <><CheckCircle2 size={16} className={styles.iconSuccess} /> Backup completed</>}
                  {backupState.status === "failed" && <><XCircle size={16} className={styles.iconError} /> Backup failed</>}
                </div>

                {rateLimitWaitSec > 0 && (
                  <div className={styles.rateLimitBanner}>
                    <Loader2 size={14} className={styles.spin} /> Rate limited — waiting {rateLimitWaitSec}s...
                  </div>
                )}

                <div className={styles.progressBarBg}>
                  <div className={styles.progressBarFill} style={{ width: `${progress}%` }} />
                </div>
                <div className={styles.progressStats}>
                  <span>Total: {backupState.total}</span>
                  <span className={styles.statCopied}>Copied: {backupState.copied}</span>
                  <button
                    className={`${styles.statSkipped} ${styles.statBtn}`}
                    onClick={() => backupState.skipped > 0 && setSkippedModalOpen(true)}
                    disabled={backupState.skipped === 0}
                  >
                    Skipped: {backupState.skipped}
                  </button>
                  {backupState.failed > 0 && (
                    <button
                      className={`${styles.statFailed} ${styles.statBtn}`}
                      onClick={() => setFailedModalOpen(true)}
                    >
                      Failed: {backupState.failed}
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
        </div>
      </div>

      {/* Skipped files modal */}
      {skippedModalOpen && (
        <div className={styles.modalOverlay} onClick={() => setSkippedModalOpen(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3>Skipped files ({backupState.skippedFiles?.length ?? 0})</h3>
              <button className={styles.iconBtn} onClick={() => setSkippedModalOpen(false)}><X size={18} /></button>
            </div>
            <div className={styles.modalBody}>
              {backupState.skippedFiles?.map((f, i) => (
                <div key={i} className={styles.fileRow}>
                  <span className={styles.fileName}>{f.path === '/' ? '' : f.path + '/'}{f.filename}</span>
                  <span className={styles.fileReason}>{f.reason}</span>
                </div>
              ))}
              {!backupState.skippedFiles?.length && <p className={styles.empty}>No skipped files.</p>}
            </div>
          </div>
        </div>
      )}

      {/* Failed files modal */}
      {failedModalOpen && (
        <div className={styles.modalOverlay} onClick={() => setFailedModalOpen(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h3>Failed files ({backupState.failedFiles?.length ?? 0})</h3>
              <button className={styles.iconBtn} onClick={() => setFailedModalOpen(false)}><X size={18} /></button>
            </div>
            <div className={styles.modalBody}>
              {backupState.failedFiles?.map((f, i) => (
                <div key={i} className={styles.fileRow}>
                  <span className={styles.fileName}>{f.path === '/' ? '' : f.path + '/'}{f.filename}</span>
                  <span className={styles.fileReason}>{f.reason}</span>
                </div>
              ))}
              {!backupState.failedFiles?.length && <p className={styles.empty}>No failed files.</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
