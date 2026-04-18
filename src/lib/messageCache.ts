/**
 * Shared in-memory cache for Telegram getMessages() results.
 *
 * This prevents the flood-wait bans caused by rapid messages.GetHistory calls.
 * The cache is shared across all API routes within the same Node.js process.
 */

interface TelegramMessage {
  id: number;
  message?: string;
  media?: unknown;
  date: number;
  [key: string]: unknown;
}

interface MessageCache {
  messages: TelegramMessage[];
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

export function setCachedMessages(messages: TelegramMessage[], totalCount: number): void {
  messageCache = { messages, totalCount, timestamp: Date.now() };
}

export function invalidateMessageCache(): void {
  messageCache = null;
}

/**
 * Update specific messages in cache by their IDs
 * This allows incremental updates without refetching all messages
 */
export function updateCachedMessages(updatedMessages: TelegramMessage[]): void {
  if (!messageCache) return;

  const updatedIds = new Set(updatedMessages.map(m => m.id));

  // Replace messages with matching IDs
  messageCache.messages = messageCache.messages.map(msg => {
    if (updatedIds.has(msg.id)) {
      return updatedMessages.find(m => m.id === msg.id) || msg;
    }
    return msg;
  });

  // Refresh timestamp to keep cache alive
  messageCache.timestamp = Date.now();
}

/**
 * Add new messages to the cache (for uploads)
 * New messages are prepended since Telegram returns newest first
 */
export function addCachedMessages(newMessages: TelegramMessage[]): void {
  if (!messageCache) return;

  // Prepend new messages (newest first in Telegram)
  messageCache.messages = [...newMessages, ...messageCache.messages];
  messageCache.totalCount += newMessages.length;
  messageCache.timestamp = Date.now();
}
