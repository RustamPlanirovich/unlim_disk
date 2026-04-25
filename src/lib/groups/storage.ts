import fs from 'fs';
import path from 'path';
import type { GroupsConfig } from './types';

const DATA_DIR = path.join(process.cwd(), 'data');
const GROUPS_FILE = path.join(DATA_DIR, 'groups.json');

export function loadGroups(): GroupsConfig {
  try {
    if (fs.existsSync(GROUPS_FILE)) {
      return JSON.parse(fs.readFileSync(GROUPS_FILE, 'utf-8'));
    }
  } catch {}

  const defaultId = process.env.TELEGRAM_GROUP_ID;
  return {
    groups: defaultId
      ? [{ id: defaultId, name: 'Default', role: 'active' }]
      : [],
  };
}

export function saveGroups(config: GroupsConfig): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = GROUPS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf-8');
  fs.renameSync(tmp, GROUPS_FILE);
}

export function getActiveGroupId(): string {
  const { groups } = loadGroups();
  const active = groups.find(g => g.role === 'active');
  if (!active) throw new Error('No active group configured');
  return active.id;
}
