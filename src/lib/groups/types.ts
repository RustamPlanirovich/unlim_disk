export interface GroupConfig {
  id: string;
  name: string;
  role: 'active' | 'backup' | 'secondary';
}

export interface GroupsConfig {
  groups: GroupConfig[];
}
