export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] !== 'nodejs') return;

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
