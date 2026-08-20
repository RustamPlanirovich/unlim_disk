/**
 * Marks a failure that repeating cannot fix, so the job queue can retire the
 * job instead of spending its whole retry budget on a file that is not a ZIP.
 *
 * Its own module because both the ZIP reader that raises it and the stats
 * queries that read it back need the constant, and the reader pulls in the
 * Telegram client that those queries have no use for.
 */
export const PERMANENT_PREFIX = 'PERMANENT: ';

export function isPermanentFailure(message: string): boolean {
  return message.startsWith(PERMANENT_PREFIX);
}

/** The message without its marker, for showing a failure to a human. */
export function stripPermanentPrefix(message: string): string {
  return message.startsWith(PERMANENT_PREFIX) ? message.slice(PERMANENT_PREFIX.length) : message;
}
