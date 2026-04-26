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
    const data: GroupsConfig = await res.json();
    setGroups(data.groups || []);
  };

  const saveGroups = async (updated: GroupConfig[]) => {
    setSaving(true);
    try {
      await fetch('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups: updated }),
      });
      setGroups(updated);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const addGroup = async () => {
    if (!newGroupId.trim() || !newGroupName.trim()) return;
    let updated = [...groups];
    if (newGroupRole === 'active') updated = updated.map(g => g.role === 'active' ? { ...g, role: 'secondary' as const } : g);
    updated.push({ id: newGroupId.trim(), name: newGroupName.trim(), role: newGroupRole });
    await saveGroups(updated);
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
