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

  installCrashLogging(logger);

  try {
    const { markOrphanedBackupInterrupted } = await import('./lib/backup/state');
    if (markOrphanedBackupInterrupted()) {
      logger.warn('A backup was running when the server stopped; it is marked interrupted and can be resumed');
    }
  } catch (error) {
    logger.error('Backup state recovery failed', {
      message: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    const { autostartAutoBackup } = await import('./lib/backup/autoBackup');
    logger.info('Automatic backup checked', autostartAutoBackup());
  } catch (error) {
    logger.error('Automatic backup autostart failed', {
      message: error instanceof Error ? error.message : String(error),
    });
  }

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

let crashLoggingInstalled = false;

/**
 * Records what killed a request, with a stack, into the application log.
 *
 * Next prints an unhandled rejection to stderr as one line — `⨯
 * unhandledRejection: unwind` — and that is all we had after the server spent
 * nine minutes listening on a dead event loop: no stack, no module, nothing to
 * tell a WASM abort in an image decoder from one in a PDF parser. The reason of
 * such a rejection is often a bare string rather than an Error, so it is
 * inspected rather than assumed to carry a stack, and a stack is captured here
 * as well — it names the module that was awaiting, which is the part worth
 * having.
 *
 * Both handlers only observe. Turning an unhandled rejection into an exit is a
 * separate decision with its own risks, and the watchdog in scripts/ covers the
 * outcome we actually care about.
 */
function installCrashLogging(logger: { error: (message: string, meta?: Record<string, unknown>) => void }): void {
  if (crashLoggingInstalled) return;
  crashLoggingInstalled = true;

  const describe = (value: unknown): Record<string, unknown> => ({
    type: typeof value,
    constructor: value?.constructor?.name ?? null,
    message: value instanceof Error ? value.message : String(value),
    stack: value instanceof Error ? value.stack : null,
    observedAt: new Error('observed here').stack,
  });

  process.on('unhandledRejection', reason => {
    logger.error('Unhandled rejection', describe(reason));
  });

  process.on('uncaughtException', error => {
    logger.error('Uncaught exception', describe(error));
  });
}
