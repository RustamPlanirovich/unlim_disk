/**
 * Shared in-memory cache for Telegram getMessages() results.
 * 
 * This prevents the flood-wait bans caused by rapid messages.GetHistory calls.
 * The cache is shared across all API routes within the same Node.js process.
 */

interface MessageCache {
  messages: any[];
  totalCount: number;
  timestamp: number;
}

let messageCache: MessageCache | null = null;
const MESSAGE_CACHE_TTL = 30_000; // 30 seconds

export function getCachedMessages(): MessageCache | null {
  if (!messageCache) return null;
  if (Date.now() - messageCache.timestamp > MESSAGE_CACHE_TTL) return null;
  return messageCache;
}

export function setCachedMessages(messages: any[], totalCount: number): void {
  messageCache = { messages, totalCount, timestamp: Date.now() };
}

export function invalidateMessageCache(): void {
  messageCache = null;
}
