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

/**
 * A disk id taken from a request, or the active disk when none was named.
 *
 * `null` means the id names no configured disk, and the caller must refuse
 * rather than fall back: ids are message ids, unique per disk and not globally,
 * so quietly substituting the active disk would apply the request to whatever
 * different file happens to carry that id there. That is how an edit to a book
 * on a secondary disk would rewrite an unrelated book on the primary one.
 */
export function resolveGroupId(requested: unknown): string | null {
  if (typeof requested === 'string' && requested.trim()) {
    const id = requested.trim();
    return loadGroups().groups.some(group => group.id === id) ? id : null;
  }
  try {
    return getActiveGroupId();
  } catch {
    return null;
  }
}

/**
 * A disk id the request has to name, with no fallback at all.
 *
 * For anything that acts on existing message ids — delete, move, rename, edit,
 * restore, purge. `resolveGroupId` fills a missing id with the active disk, and
 * a client that forgot to send it then edits whatever file carries the same id
 * there: the drive did exactly that while browsing a secondary disk. Creating
 * something new may still default; changing something that exists may not.
 */
export function requireNamedGroupId(requested: unknown): string | null {
  if (typeof requested !== 'string' || !requested.trim()) return null;
  return resolveGroupId(requested);
}

export function getActiveGroupId(): string {
  const { groups } = loadGroups();
  const active = groups.find(g => g.role === 'active');
  if (!active) throw new Error('No active group configured');
  return active.id;
}
