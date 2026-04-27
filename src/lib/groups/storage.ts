import { getStateDb } from '../state/db';
import type { GroupConfig, GroupsConfig } from './types';

function getDefaultGroups(): GroupsConfig {
  const defaultId = process.env['TELEGRAM_GROUP_ID'];
  return {
    groups: defaultId
      ? [{ id: defaultId, name: 'Default', role: 'active' }]
      : [],
  };
}

export function loadGroups(): GroupsConfig {
  const database = getStateDb();
  const rows = database.prepare(`
    SELECT id, name, role
    FROM groups
    ORDER BY CASE WHEN role = 'active' THEN 0 ELSE 1 END, name ASC, id ASC
  `).all() as GroupConfig[];

  if (rows.length === 0) {
    return getDefaultGroups();
  }

  return { groups: rows };
}

export function saveGroups(config: GroupsConfig): void {
  const database = getStateDb();
  const clearStatement = database.prepare('DELETE FROM groups');
  const insertStatement = database.prepare(`
    INSERT INTO groups (id, name, role, created_at, updated_at)
    VALUES (@id, @name, @role, @createdAt, @updatedAt)
  `);

  const transaction = database.transaction((nextConfig: GroupsConfig) => {
    clearStatement.run();
    const now = Date.now();
    for (const group of nextConfig.groups) {
      insertStatement.run({
        id: group.id,
        name: group.name,
        role: group.role,
        createdAt: now,
        updatedAt: now,
      });
    }
  });

  transaction(config);
}

export function getActiveGroupId(): string {
  const { groups } = loadGroups();
  const active = groups.find(g => g.role === 'active');
  if (!active) throw new Error('No active group configured');
  return active.id;
}
