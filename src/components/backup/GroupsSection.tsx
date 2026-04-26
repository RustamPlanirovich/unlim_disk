'use client';

import { Loader2, Plus, Check, X, Edit2, Trash2, AlertCircle } from 'lucide-react';
import type { GroupConfig } from '@/lib/groups/types';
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
}

export default function GroupsSection({
  groups, saving, showAddGroup, setShowAddGroup,
  newGroupId, setNewGroupId, newGroupName, setNewGroupName, newGroupRole, setNewGroupRole,
  editingGroup, setEditingGroup, editName, setEditName, editRole, setEditRole,
  error, onAdd, onDelete, onStartEdit, onSaveEdit, roleLabel, roleBadgeClass,
}: GroupsSectionProps) {
  return (
    <section className={styles.section}>
      <div className={styles.sectionHeader}>
        <h2>Группы</h2>
        <button className={styles.addBtn} onClick={() => setShowAddGroup(v => !v)}>
          <Plus size={16} /> Добавить группу
        </button>
      </div>

      {error && <div className={styles.errorBox}><AlertCircle size={16} /> {error}</div>}

      {showAddGroup && (
        <div className={styles.addGroupForm}>
          <input className={styles.input} placeholder="ID группы (например, -1001234567890)" value={newGroupId} onChange={e => setNewGroupId(e.target.value)} />
          <input className={styles.input} placeholder="Отображаемое имя" value={newGroupName} onChange={e => setNewGroupName(e.target.value)} />
          <select className={styles.select} value={newGroupRole} onChange={e => setNewGroupRole(e.target.value as GroupConfig['role'])}>
            <option value="active">Активная</option>
            <option value="backup">Резервная</option>
            <option value="secondary">Вторичная</option>
          </select>
          <button className={styles.btnPrimary} onClick={onAdd} disabled={saving}>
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
                <select className={styles.selectInline} value={editRole} onChange={e => setEditRole(e.target.value as GroupConfig['role'])}>
                  <option value="active">Активная</option>
                  <option value="backup">Резервная</option>
                  <option value="secondary">Вторичная</option>
                </select>
                <button className={styles.iconBtn} onClick={onSaveEdit} disabled={saving}><Check size={16} /></button>
                <button className={styles.iconBtn} onClick={() => setEditingGroup(null)}><X size={16} /></button>
              </>
            ) : (
              <>
                <span className={styles.groupName}>{g.name}</span>
                <span className={styles.groupId}>{g.id}</span>
                <span className={`${styles.badge} ${roleBadgeClass(g.role)}`}>{roleLabel(g.role)}</span>
                <button className={styles.iconBtn} onClick={() => onStartEdit(g)} title="Редактировать"><Edit2 size={15} /></button>
                <button className={styles.iconBtn} onClick={() => onDelete(g.id)} title="Удалить"><Trash2 size={15} /></button>
              </>
            )}
          </div>
        ))}
        {groups.length === 0 && <p className={styles.empty}>Группы не настроены. Добавьте выше.</p>}
      </div>
    </section>
  );
}
