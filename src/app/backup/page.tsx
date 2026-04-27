"use client";

import { useEffect, useState } from "react";
import { Shield, Menu } from "lucide-react";
import styles from "./page.module.css";
import type { GroupConfig } from "@/lib/groups/types";
import Sidebar from "@/components/Sidebar";
import { useBackupGroups } from "@/hooks/useBackupGroups";
import { useBackupRunner } from "@/hooks/useBackupRunner";
import HealthStatusCard from "@/components/backup/HealthStatusCard";
import RecoveryWizard from "@/components/backup/RecoveryWizard";
import GroupsSection from "@/components/backup/GroupsSection";
import BackupRunner from "@/components/backup/BackupRunner";
import LogViewer from "@/components/backup/LogViewer";
import FileListModal from "@/components/backup/FileListModal";
import GroupMembersModal from "@/components/backup/GroupMembersModal";

interface HealthStatus {
  healthy: boolean;
  botReceiver: { enabled: boolean; configured: boolean; offset: number | null; stateFileExists: boolean };
  notifications: { configured: boolean; botTokenPresent: boolean; chatIdPresent: boolean };
  checkedAt: string;
}

interface LogEntry { ts: string; level: string; message: string; meta?: Record<string, unknown> }

export default function BackupPage() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Health
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);

  // Recovery wizard
  const [recoveryStep, setRecoveryStep] = useState<1 | 2 | 3>(1);
  const [recoveryMessage, setRecoveryMessage] = useState('');
  const [rebuildingIndex, setRebuildingIndex] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');

  // Logs
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [logLevel, setLogLevel] = useState('');
  const [logLoading, setLogLoading] = useState(false);
  const [logOpen, setLogOpen] = useState(false);

  // Modals
  const [skippedModalOpen, setSkippedModalOpen] = useState(false);
  const [failedModalOpen, setFailedModalOpen] = useState(false);
  const [membersGroup, setMembersGroup] = useState<GroupConfig | null>(null);
  const [memberCounts, setMemberCounts] = useState<Record<string, number>>({});

  const groupsHook = useBackupGroups();
  const runnerHook = useBackupRunner(groupsHook.groups);

  const fetchHealth = async () => {
    setHealthLoading(true);
    try {
      const res = await fetch('/api/health');
      setHealth(await res.json());
    } catch { setHealth(null); }
    finally { setHealthLoading(false); }
  };

  const fetchLogs = async (level = logLevel) => {
    setLogLoading(true);
    try {
      const url = level ? `/api/upload-log?level=${level}` : '/api/upload-log';
      const res = await fetch(url);
      const data = await res.json();
      setLogEntries(data.entries || []);
    } catch { setLogEntries([]); }
    finally { setLogLoading(false); }
  };

  const rebuildIndex = async () => {
    setRecoveryError(''); setRecoveryMessage(''); setRebuildingIndex(true);
    try {
      const res = await fetch('/api/disk-index?action=rebuild', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to rebuild index');
      setRecoveryMessage(`Index rebuilt successfully (${data.buckets ?? 0} buckets).`);
      setRecoveryStep(3);
      await Promise.all([runnerHook.fetchStatus(), groupsHook.fetchGroups()]);
    } catch (e: any) {
      setRecoveryError(e.message);
      setRecoveryStep(2);
    } finally { setRebuildingIndex(false); }
  };

  useEffect(() => {
    groupsHook.fetchGroups();
    runnerHook.fetchStatus();
    fetchHealth();
  }, []);

  useEffect(() => {
    if (groupsHook.groups.length === 0) return;
    groupsHook.groups.forEach(g => {
      fetch(`/api/groups/${encodeURIComponent(g.id)}/members`)
        .then(r => r.json())
        .then(data => {
          if (data.total !== undefined) {
            setMemberCounts(prev => ({ ...prev, [g.id]: data.total }));
          }
        })
        .catch(() => {});
    });
  }, [groupsHook.groups]);

  const roleLabel = (role: GroupConfig['role']) =>
    role === 'active' ? 'Активная' : role === 'backup' ? 'Резервная' : 'Вторичная';
  const roleBadgeClass = (role: GroupConfig['role']): string => {
    if (role === 'active') return styles['badgeActive'] ?? '';
    if (role === 'backup') return styles['badgeBackup'] ?? '';
    return styles['badgeSecondary'] ?? '';
  };
  const groupName = (id: string) => groupsHook.groups.find(g => g.id === id)?.name || id;

  return (
    <div className={styles['container']}>
      <Sidebar
        collapsed={sidebarCollapsed}
        onCollapse={setSidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onMobileClose={() => setMobileMenuOpen(false)}
        activePage="backup"
      />

      <div className={styles['main']}>
        <div className={styles['header']}>
          <button className={styles['hamburgerBtn']} onClick={() => setMobileMenuOpen(true)}><Menu size={24} /></button>
          <h1 className={styles['title']}><Shield size={22} /> Резервное копирование</h1>
        </div>

        <div className={styles['content']}>
          <HealthStatusCard health={health} healthLoading={healthLoading} onRefresh={fetchHealth} />

          <RecoveryWizard
            step={recoveryStep}
            message={recoveryMessage}
            error={recoveryError}
            rebuilding={rebuildingIndex}
            onRebuild={rebuildIndex}
            onResetStep={() => setRecoveryStep(1)}
          />

          <GroupsSection
            groups={groupsHook.groups}
            saving={groupsHook.saving}
            showAddGroup={groupsHook.showAddGroup}
            setShowAddGroup={groupsHook.setShowAddGroup}
            newGroupId={groupsHook.newGroupId} setNewGroupId={groupsHook.setNewGroupId}
            newGroupName={groupsHook.newGroupName} setNewGroupName={groupsHook.setNewGroupName}
            newGroupRole={groupsHook.newGroupRole} setNewGroupRole={groupsHook.setNewGroupRole}
            editingGroup={groupsHook.editingGroup} setEditingGroup={groupsHook.setEditingGroup}
            editName={groupsHook.editName} setEditName={groupsHook.setEditName}
            editRole={groupsHook.editRole} setEditRole={groupsHook.setEditRole}
            error={groupsHook.error}
            onAdd={groupsHook.addGroup}
            onDelete={groupsHook.deleteGroup}
            onStartEdit={groupsHook.startEdit}
            onSaveEdit={groupsHook.saveEdit}
            roleLabel={roleLabel}
            roleBadgeClass={roleBadgeClass}
            onOpenMembers={setMembersGroup}
            memberCounts={memberCounts}
          />

          <BackupRunner
            groups={groupsHook.groups}
            backupState={runnerHook.backupState}
            sourceId={runnerHook.sourceId}
            setSourceId={runnerHook.setSourceId}
            targetIds={runnerHook.targetIds}
            starting={runnerHook.starting}
            pausing={runnerHook.pausing}
            error={runnerHook.error}
            isResumable={runnerHook.isResumable}
            canStart={runnerHook.canStart}
            progress={runnerHook.progress}
            rateLimitWaitSec={runnerHook.rateLimitWaitSec}
            onToggleTarget={runnerHook.toggleTarget}
            onStart={runnerHook.startBackup}
            onPause={runnerHook.pauseBackup}
            onReset={runnerHook.resetBackup}
            roleLabel={roleLabel}
            roleBadgeClass={roleBadgeClass}
            groupName={groupName}
          />

          <LogViewer
            entries={logEntries}
            loading={logLoading}
            level={logLevel}
            open={logOpen}
            onToggle={() => { if (!logOpen) fetchLogs(logLevel); setLogOpen(v => !v); }}
            onRefresh={() => fetchLogs(logLevel)}
            onLevelChange={level => { setLogLevel(level); if (logOpen) fetchLogs(level); }}
          />
        </div>
      </div>

      <FileListModal
        open={skippedModalOpen}
        onClose={() => setSkippedModalOpen(false)}
        title="Пропущенные файлы"
        files={runnerHook.backupState.skippedFiles ?? []}
      />
      <FileListModal
        open={failedModalOpen}
        onClose={() => setFailedModalOpen(false)}
        title="Файлы с ошибками"
        files={runnerHook.backupState.failedFiles ?? []}
      />
      <GroupMembersModal
        groupId={membersGroup?.id ?? null}
        groupName={membersGroup?.name ?? ''}
        onClose={() => setMembersGroup(null)}
      />
    </div>
  );
}
