/**
 * One instance per process, however many copies of the calling module exist.
 *
 * The standalone build splits routes into chunks, and a module used by several
 * of them is copied into each: the Telegram queue was found in three chunks and
 * the rate limiter in eight. A module-level `const` is then one value *per
 * chunk* — three queues each with its own concurrency limit, and three
 * AsyncLocalStorage instances, so a backup that marked itself low priority in
 * one was seen as high priority by the pool created in another. Caches had the
 * same split: an invalidation in one route left the copy in another stale.
 *
 * `Symbol.for` resolves through the runtime-wide symbol registry, which every
 * copy of a module shares, so the value lives on `globalThis` under one key.
 * The session pool and the book index worker solved this before by hand; this
 * is that, once.
 */
export function processSingleton<T>(key: string, create: () => T): T {
  const store = globalThis as unknown as Record<symbol, unknown>;
  const symbol = Symbol.for(`unlim-disk:${key}`);
  if (!(symbol in store)) store[symbol] = create();
  return store[symbol] as T;
}
