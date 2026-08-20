import { getGroupTotals } from '@/lib/diskIndex/db';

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

export async function getGroupUsageBytes(groupId: string): Promise<number> {
  const totals = await getGroupTotals(groupId);
  return totals.totalSize;
}

export async function getGroupUsage(groupId: string): Promise<GroupUsage> {
  const usageBytes = await getGroupUsageBytes(groupId);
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

export async function assertGroupCanAcceptUpload(groupId: string, incomingBytes: number): Promise<void> {
  const usage = await getGroupUsage(groupId);
  if (usage.isUploadBlocked || incomingBytes > usage.uploadAllowedBytes) {
    const error = new Error('Group storage limit is reached. Select another group for upload.');
    (error as Error & { code?: string; usage?: GroupUsage }).code = 'GROUP_STORAGE_LIMIT';
    (error as Error & { usage?: GroupUsage }).usage = usage;
    throw error;
  }
}
