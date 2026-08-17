export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;

  // Load .env before anything else: several modules (e.g. the Telegram pool)
  // read process.env at module scope, so they must not be imported first.
  // Dynamic import keeps this off the Edge runtime, which has no fs.
  await import('./lib/env');

  const [{ createLogger }, { autostartBookIndexWorker }] = await Promise.all([
    import('./lib/logger'),
    import('./lib/books/indexWorker'),
  ]);
  const logger = createLogger('instrumentation');

  try {
    const result = autostartBookIndexWorker();
    logger.info('Book index worker autostart checked', {
      enabled: result.enabled,
      reason: result.reason,
      running: result.status.running,
    });
  } catch (error) {
    logger.error('Book index worker autostart failed', {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
