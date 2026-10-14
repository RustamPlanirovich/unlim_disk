'use client';

import { useState, useEffect } from 'react';
import type { GroupConfig, GroupsConfig } from '@/lib/groups/types';

export function useBackupGroups() {
  const [groups, setGroups] = useState<GroupConfig[]>([]);
  const [saving, setSaving] = useState(false);
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [newGroupId, setNewGroupId] = useState('');
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupRole, setNewGroupRole] = useState<GroupConfig['role']>('secondary');
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<GroupConfig['role']>('secondary');
  const [error, setError] = useState('');

  const fetchGroups = async () => {
    const res = await fetch('/api/groups');
    const data = await res.json() as Partial<GroupsConfig>;
    setGroups(data.groups ?? []);
  };

  /**
   * Shows the change only once the server has taken it. A refused save — "exactly
   * one group must be active", say — used to be shown as saved anyway.
   */
  const saveGroups = async (updated: GroupConfig[]): Promise<boolean> => {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups: updated }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        setError(body.error ?? `Не удалось сохранить диски (${res.status})`);
        await fetchGroups().catch(() => {});
        return false;
      }
      setGroups(updated);
      return true;
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить диски');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addGroup = async () => {
    if (!newGroupId.trim() || !newGroupName.trim()) return;
    let updated = [...groups];
    if (newGroupRole === 'active') updated = updated.map(g => g.role === 'active' ? { ...g, role: 'secondary' as const } : g);
    updated.push({ id: newGroupId.trim(), name: newGroupName.trim(), role: newGroupRole });
    if (!await saveGroups(updated)) return;
    setNewGroupId(''); setNewGroupName(''); setNewGroupRole('secondary'); setShowAddGroup(false);
  };

  const deleteGroup = async (id: string) => {
    const group = groups.find(g => g.id === id);
    if (group?.role === 'active') { setError('Нельзя удалить активную группу.'); return; }
    await saveGroups(groups.filter(g => g.id !== id));
  };

  const startEdit = (g: GroupConfig) => { setEditingGroup(g.id); setEditName(g.name); setEditRole(g.role); };

  const saveEdit = async () => {
    if (!editingGroup) return;
    const updated = groups.map(g => {
      if (g.id === editingGroup) return { ...g, name: editName, role: editRole };
      if (editRole === 'active' && g.role === 'active') return { ...g, role: 'secondary' as const };
      return g;
    });
    await saveGroups(updated);
    setEditingGroup(null);
  };

  return {
    groups, saving, showAddGroup, setShowAddGroup,
    newGroupId, setNewGroupId, newGroupName, setNewGroupName, newGroupRole, setNewGroupRole,
    editingGroup, setEditingGroup, editName, setEditName, editRole, setEditRole,
    error, setError,
    fetchGroups, addGroup, deleteGroup, startEdit, saveEdit,
  };
}
