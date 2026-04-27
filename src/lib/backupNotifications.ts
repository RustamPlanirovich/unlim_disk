import { getTelegramClient } from '@/lib/telegram/client';

function buildMessage(event: string, details: Record<string, unknown>): string {
  const lines = [`Backup: ${event}`];

  if (typeof details['sourceGroupId'] === 'string') {
    lines.push(`Source: ${details['sourceGroupId']}`);
  }

  if (Array.isArray(details['targetGroupIds']) && details['targetGroupIds'].length > 0) {
    lines.push(`Targets: ${details['targetGroupIds'].join(', ')}`);
  }

  if (typeof details['status'] === 'string') {
    lines.push(`Status: ${details['status']}`);
  }

  if (typeof details['currentFile'] === 'string' && details['currentFile']) {
    lines.push(`File: ${details['currentFile']}`);
  }

  if (typeof details['error'] === 'string' && details['error']) {
    lines.push(`Error: ${details['error']}`);
  }

  return lines.join('\n');
}

export async function notifyBackupEvent(event: string, details: Record<string, unknown> = {}): Promise<void> {
  const groupId = process.env['TELEGRAM_BACKUP_GROUP_ID'] || process.env['TELEGRAM_GROUP_ID'];
  if (!groupId) return;

  const client = await getTelegramClient();
  await client.sendMessage(groupId, {
    message: buildMessage(event, details),
  });
}
