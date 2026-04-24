/**
 * Shared in-memory cache for Telegram getMessages() results.
 *
 * This prevents the flood-wait bans caused by rapid messages.GetHistory calls.
 * The cache is shared across all API routes within the same Node.js process.
 *
 * Now includes LRU (Least Recently Used) eviction strategy to prevent memory bloat.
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

interface CacheEntry {
  data: MessageCache;
  lastAccessed: number;
}

// LRU Cache implementation
const MAX_CACHE_SIZE = 1000; // Max 1000 messages in memory
const MESSAGE_CACHE_TTL = 30_000; // 30 seconds
const CLEANUP_INTERVAL = 60_000; // Cleanup every 60 seconds

let messageCache: MessageCache | null = null;
let cacheAccessLog: Map<number, number> = new Map(); // messageId -> lastAccessTime

// Periodic cleanup of old entries
let cleanupTimer: NodeJS.Timeout | null = null;

function startCleanupTimer() {
  if (cleanupTimer) return;

  cleanupTimer = setInterval(() => {
    if (!messageCache) return;

    const now = Date.now();
    const oldestAllowed = now - MESSAGE_CACHE_TTL;

    // Remove messages that haven't been accessed recently
    const accessedIds = new Set<number>();
    cacheAccessLog.forEach((lastAccess, id) => {
      if (lastAccess >= oldestAllowed) {
        accessedIds.add(id);
      }
    });

    // Keep only recently accessed messages
    if (messageCache.messages.length > MAX_CACHE_SIZE) {
      const sortedByAccess = Array.from(cacheAccessLog.entries())
        .sort((a, b) => b[1] - a[1]) // Sort by lastAccess descending
        .slice(0, MAX_CACHE_SIZE)
        .map(([id]) => id);

      const keepIds = new Set(sortedByAccess);
      messageCache.messages = messageCache.messages.filter(msg => keepIds.has(msg.id));

      // Update access log
      cacheAccessLog = new Map(sortedByAccess.map(id => [id, cacheAccessLog.get(id)!]));
    }

    // Clear access log for removed messages
    const currentIds = new Set(messageCache.messages.map(m => m.id));
    cacheAccessLog.forEach((_, id) => {
      if (!currentIds.has(id)) {
        cacheAccessLog.delete(id);
      }
    });
  }, CLEANUP_INTERVAL);
}

function stopCleanupTimer() {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}

export function getCachedMessages(): MessageCache | null {
  if (!messageCache) return null;
  if (Date.now() - messageCache.timestamp > MESSAGE_CACHE_TTL) {
    invalidateMessageCache();
    return null;
  }

  // Update access time for all messages in cache
  const now = Date.now();
  messageCache.messages.forEach(msg => {
    cacheAccessLog.set(msg.id, now);
  });

  return messageCache;
}

export function setCachedMessages(messages: TelegramMessage[], totalCount: number): void {
  // Enforce size limit with LRU eviction
  let messagesToCache = messages;

  if (messages.length > MAX_CACHE_SIZE) {
    // Keep only the most recent messages
    messagesToCache = messages.slice(0, MAX_CACHE_SIZE);
  }

  messageCache = {
    messages: messagesToCache,
    totalCount,
    timestamp: Date.now()
  };

  // Initialize access log for all messages
  const now = Date.now();
  cacheAccessLog.clear();
  messagesToCache.forEach(msg => {
    cacheAccessLog.set(msg.id, now);
  });

  // Start cleanup timer if not already running
  startCleanupTimer();
}

export function invalidateMessageCache(): void {
  messageCache = null;
  cacheAccessLog.clear();
  stopCleanupTimer();
}

/**
 * Get cache statistics for monitoring
 */
export function getCacheStats() {
  return {
    cachedMessageCount: messageCache?.messages.length ?? 0,
    totalCount: messageCache?.totalCount ?? 0,
    cacheAge: messageCache ? Date.now() - messageCache.timestamp : 0,
    accessLogSize: cacheAccessLog.size,
    isValid: messageCache ? Date.now() - messageCache.timestamp <= MESSAGE_CACHE_TTL : false
  };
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
