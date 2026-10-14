'use client';

import { useEffect, useState } from 'react';
import { Loader2, Plus, Check, X, Edit2, Trash2, AlertCircle, ExternalLink, Users } from 'lucide-react';
import type { GroupConfig } from '@/lib/groups/types';
import { formatSize } from '@/lib/files/formatters';
import styles from '@/app/backup/page.module.css';

interface GroupsSectionProps {
  groups: GroupConfig[];
  saving: boolean;
  showAddGroup: boolean;
  setShowAddGroup: React.Dispatch<React.SetStateAction<boolean>>;
  newGroupId: string; setNewGroupId: (v: string) => void;
  newGroupName: string; setNewGroupName: (v: string) => void;
  newGroupRole: GroupConfig['role']; setNewGroupRole: (v: GroupConfig['role']) => void;
  editingGroup: string | null; setEditingGroup: (v: string | null) => void;
  editName: string; setEditName: (v: string) => void;
  editRole: GroupConfig['role']; setEditRole: (v: GroupConfig['role']) => void;
  error: string;
  onAdd: () => void;
  onDelete: (id: string) => void;
  onStartEdit: (g: GroupConfig) => void;
  onSaveEdit: () => void;
  roleLabel: (role: GroupConfig['role']) => string;
  roleBadgeClass: (role: GroupConfig['role']) => string;
  onOpenMembers: (g: GroupConfig) => void;
  memberCounts: Record<string, number>;
}

export default function GroupsSection({
  groups, saving, showAddGroup, setShowAddGroup,
  newGroupId, setNewGroupId, newGroupName, setNewGroupName, newGroupRole, setNewGroupRole,
  editingGroup, setEditingGroup, editName, setEditName, editRole, setEditRole,
  error, onAdd, onDelete, onStartEdit, onSaveEdit, roleLabel, roleBadgeClass,
  onOpenMembers, memberCounts,
}: GroupsSectionProps) {
  // One click on the bin used to drop the disk from the configuration at once —
  // right next to the edit button. The active disk is refused by the handler
  // itself with its own message, so it is not asked about.
  const confirmDelete = (group: GroupConfig) => {
    if (group.role !== 'active' && !confirm(
      `Удалить группу «${group.name}» (${group.id}) из настроек?\n\n`
      + 'Сам Telegram-чат и сообщения в нём останутся — группу можно будет добавить снова по её ID.',
    )) return;
    onDelete(group.id);
  };

  const usagePercent = (group: GroupConfig) => {
    if (!group.limitBytes) return 0;
    return Math.min(100, Math.max(0, ((group.usageBytes || 0) / group.limitBytes) * 100));
  };

  return (
    <section className={styles['section']}>
      <div className={styles['sectionHeader']}>
        <h2>Группы</h2>
        <button className={styles['addBtn']} onClick={() => setShowAddGroup(v => !v)}>
          <Plus size={16} /> Добавить группу
        </button>
      </div>

      <p className={styles['sectionHint']}>
        Группы — это Telegram-чаты, между которыми выполняется резервное копирование.
        <strong> Активная</strong> группа — источник файлов.
        <strong> Резервная</strong> — основная цель копирования.
        <strong> Вторичная</strong> — дополнительная цель.
        ID группы можно найти в ссылке на чат (формат <code>-100XXXXXXXXXX</code>).
        Значок с числом показывает количество участников — нажмите, чтобы открыть список.
      </p>

      {error && <div className={styles['errorBox']}><AlertCircle size={16} /> {error}</div>}

      {showAddGroup && (
        <div className={styles['addGroupForm']}>
          <input className={styles['input']} placeholder="ID группы (например, -1001234567890)" value={newGroupId} onChange={e => setNewGroupId(e.target.value)} />
          <input className={styles['input']} placeholder="Отображаемое имя" value={newGroupName} onChange={e => setNewGroupName(e.target.value)} />
          <select className={styles['select']} value={newGroupRole} onChange={e => setNewGroupRole(e.target.value as GroupConfig['role'])}>
            <option value="active">Активная</option>
            <option value="backup">Резервная</option>
            <option value="secondary">Вторичная</option>
          </select>
          <button className={styles['btnPrimary']} onClick={onAdd} disabled={saving}>
            {saving ? <Loader2 size={16} className={styles['spin']} /> : <Check size={16} />} Сохранить
          </button>
          <button className={styles['btnSecondary']} onClick={() => setShowAddGroup(false)}><X size={16} /> Отмена</button>
        </div>
      )}

      <div className={styles['groupList']}>
        {groups.map(g => (
          <div key={g.id} className={`${styles['groupRow']} ${g.isUploadBlocked ? styles['groupRowBlocked'] : g.isNearLimit ? styles['groupRowWarn'] : ''}`}>
            {editingGroup === g.id ? (
              <>
                <input className={styles['inputInline']} value={editName} onChange={e => setEditName(e.target.value)} />
                <select className={styles['selectInline']} value={editRole} onChange={e => setEditRole(e.target.value as GroupConfig['role'])}>
                  <option value="active">Активная</option>
                  <option value="backup">Резервная</option>
                  <option value="secondary">Вторичная</option>
                </select>
                <button className={styles['iconBtn']} onClick={onSaveEdit} disabled={saving} title="Сохранить" aria-label="Сохранить изменения группы"><Check size={16} /></button>
                <button className={styles['iconBtn']} onClick={() => setEditingGroup(null)} title="Отмена" aria-label="Отменить изменения группы"><X size={16} /></button>
              </>
            ) : (
              <>
                <span className={styles['groupName']}>{g.name}</span>
                <span className={styles['groupId']}>{g.id}</span>
                <span className={`${styles['badge']} ${roleBadgeClass(g.role)}`}>{roleLabel(g.role)}</span>
                {g.limitBytes !== undefined && (
                  <span className={`${styles['usageBadge']} ${g.isUploadBlocked ? styles['usageBlocked'] : g.isNearLimit ? styles['usageWarn'] : ''}`}>
                    {formatSize(g.usageBytes || 0)} / {formatSize(g.limitBytes)}
                    {g.isUploadBlocked && ' · заполнена'}
                    {!g.isUploadBlocked && g.isNearLimit && ' · осталось < 20 ГБ'}
                  </span>
                )}
                {memberCounts[g.id] !== undefined && (
                  <button
                    className={styles['memberCount']}
                    onClick={() => onOpenMembers(g)}
                    title="Показать участников"
                  >
                    <Users size={12} style={{ display: 'inline', marginRight: 3 }} />
                    {memberCounts[g.id]}
                  </button>
                )}
                <a
                  className={styles['iconBtn']}
                  href={`https://t.me/c/${g.id.replace(/^-100/, '')}/1`}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Открыть группу"
                  aria-label={`Открыть группу ${g.name} в Telegram`}
                ><ExternalLink size={15} /></a>
                <button className={styles['iconBtn']} onClick={() => onOpenMembers(g)} title="Участники" aria-label={`Участники группы ${g.name}`}><Users size={15} /></button>
                <button className={styles['iconBtn']} onClick={() => onStartEdit(g)} title="Редактировать" aria-label={`Редактировать группу ${g.name}`}><Edit2 size={15} /></button>
                <button className={styles['iconBtn']} onClick={() => confirmDelete(g)} title="Удалить" aria-label={`Удалить группу ${g.name}`}><Trash2 size={15} /></button>
              </>
            )}
            {editingGroup !== g.id && g.limitBytes !== undefined && (
              <div className={styles['groupUsage']}>
                <div className={styles['groupUsageBar']}>
                  <div className={styles['groupUsageFill']} style={{ width: `${usagePercent(g)}%` }} />
                </div>
                <span>
                  Доступно для загрузки: {formatSize(g.uploadAllowedBytes || 0)}
                </span>
              </div>
            )}
          </div>
        ))}
        {groups.length === 0 && <p className={styles['empty']}>Группы не настроены. Добавьте выше.</p>}
      </div>
    </section>
  );
}
