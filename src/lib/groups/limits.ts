import { getDb } from '@/lib/diskIndex/db';

export const GROUP_CAPACITY_BYTES = 1024 ** 4;
export const GROUP_UPLOAD_RESERVE_BYTES = 20 * 1024 ** 3;

export interface GroupUsage {
  usageBytes: number;
  limitBytes: number;
  reserveBytes: number;
  remainingBytes: number;
  uploadAllowedBytes: number;
  isNearLimit: boolean;
  isUploadBlocked: boolean;
}

export function getGroupUsageBytes(groupId: string): number {
  const database = getDb();
  const row = database.prepare(`
    SELECT COALESCE(SUM(size), 0) AS usage
    FROM items
    WHERE group_id = ?
      AND type = 'file'
      AND deleted_at IS NULL
  `).get(groupId) as { usage: number | null };

  return Number(row.usage ?? 0);
}

export function getGroupUsage(groupId: string): GroupUsage {
  const usageBytes = getGroupUsageBytes(groupId);
  const remainingBytes = Math.max(0, GROUP_CAPACITY_BYTES - usageBytes);
  const uploadAllowedBytes = Math.max(0, remainingBytes - GROUP_UPLOAD_RESERVE_BYTES);

  return {
    usageBytes,
    limitBytes: GROUP_CAPACITY_BYTES,
    reserveBytes: GROUP_UPLOAD_RESERVE_BYTES,
    remainingBytes,
    uploadAllowedBytes,
    isNearLimit: remainingBytes <= GROUP_UPLOAD_RESERVE_BYTES,
    isUploadBlocked: uploadAllowedBytes <= 0,
  };
}

export function assertGroupCanAcceptUpload(groupId: string, incomingBytes: number): void {
  const usage = getGroupUsage(groupId);
  if (usage.isUploadBlocked || incomingBytes > usage.uploadAllowedBytes) {
    const error = new Error('Group storage limit is reached. Select another group for upload.');
    (error as Error & { code?: string; usage?: GroupUsage }).code = 'GROUP_STORAGE_LIMIT';
    (error as Error & { usage?: GroupUsage }).usage = usage;
    throw error;
  }
}
