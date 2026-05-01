export interface GroupConfig {
  id: string;
  name: string;
  role: 'active' | 'backup' | 'secondary';
  usageBytes?: number;
  limitBytes?: number;
  reserveBytes?: number;
  remainingBytes?: number;
  uploadAllowedBytes?: number;
  isNearLimit?: boolean;
  isUploadBlocked?: boolean;
}

export interface GroupsConfig {
  groups: GroupConfig[];
}
