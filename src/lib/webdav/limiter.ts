/**
 * A counting semaphore for the WebDAV bridge: at most `concurrency` tasks run
 * at once, the rest wait in arrival order.
 *
 * The bridge uses two. One bounds how many PUT bodies may be spooled to disk at
 * the same time — a client that pushes faster than Telegram accepts is held
 * back by TCP rather than by an ever-growing pile of temp files. The other
 * serialises the calls that create messages in Telegram, as the old unbounded
 * queue did, but without that queue holding every waiting body in memory.
 */

export interface Limiter {
  /** Runs `task` once a slot is free; the slot is released however it ends. */
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Tasks currently running. */
  readonly active: number;
  /** Tasks waiting for a slot. */
  readonly waiting: number;
}

export function createLimiter(concurrency: number): Limiter {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`Limiter concurrency must be a positive integer, got ${concurrency}`);
  }
  let active = 0;
  const queue: Array<() => void> = [];

  const release = () => {
    const next = queue.shift();
    if (next !== undefined) {
      // The slot passes straight to the next task: `active` stays the same.
      next();
    } else {
      active--;
    }
  };

  const acquire = (): Promise<void> => {
    if (active < concurrency) {
      active++;
      return Promise.resolve();
    }
    return new Promise<void>(resolve => queue.push(resolve));
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
    get active() { return active; },
    get waiting() { return queue.length; },
  };
}
