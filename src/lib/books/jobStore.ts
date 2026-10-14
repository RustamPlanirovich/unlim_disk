import { ensureSchema, query, withTransaction } from '@/lib/pg/client';
import { createLogger } from '@/lib/logger';
import { PERMANENT_PREFIX } from './permanentError';

const logger = createLogger('job-store');

/**
 * The book indexer's work queue.
 *
 * It lived in SQLite as a status column that workers wrote by hand: a batch was
 * selected, marked 'running' in a second statement, and a sweeper looked for
 * rows that stayed 'running' too long because the process died between the two.
 * Postgres claims a batch and marks it in one statement that no other worker
 * can race, so the queue is a queue rather than a convention.
 */

/** Job types that read the book file itself — a permanent failure in one
 *  condemns the others, since they all go through the same ZIP reader. */
export const FILE_READING_JOB_TYPES = ['extract-text', 'extract-metadata', 'cover'];
const PERMANENT_PATTERN = `${PERMANENT_PREFIX}%`;
/** Headroom over the slowest single job, so the sweep only catches dead workers. */
const STUCK_JOB_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export interface IndexJob {
  id: number;
  /** A message id is unique inside its group, not across groups: both halves
   *  are needed to name a file. */
  groupId: string;
  bookId: number;
  type: string;
  attempts: number;
}

export interface JobCounts {
  pendingJobs: number;
  runningJobs: number;
  /** Distinct books with a failed job, not the number of failed rows. */
  failedJobs: number;
  pendingByType: Record<string, number>;
}

export interface FailedJobRow {
  groupId: string;
  bookId: number;
  types: string[];
  error: string;
  attempts: number;
  updatedAt: number;
}

async function migrate(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS book_index_jobs (
      id bigserial PRIMARY KEY,
      book_id bigint NOT NULL,
      group_id text NOT NULL,
      type text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      attempts integer NOT NULL DEFAULT 0,
      priority integer NOT NULL DEFAULT 100,
      error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      run_after timestamptz NOT NULL DEFAULT now()
    )
  `);
  // The claim query's exact access path: ready work, best priority first.
  await query(`
    CREATE INDEX IF NOT EXISTS idx_book_jobs_ready
    ON book_index_jobs (priority, created_at)
    WHERE status = 'pending'
  `);
  await query('CREATE INDEX IF NOT EXISTS idx_book_jobs_group_book ON book_index_jobs (group_id, book_id, type)');
  await query('CREATE INDEX IF NOT EXISTS idx_book_jobs_status ON book_index_jobs (status)');
  logger.info('Job store ready');
}

export function ensureJobStore(): Promise<void> {
  return ensureSchema('jobs', migrate);
}

/**
 * Adds one job per book, skipping books that already have one of this type and
 * books whose file failed permanently. A failure that was not permanent — a
 * flaky download — reuses its row instead of adding a second one, so a book
 * never accumulates more than one job of a type however often this runs.
 */
export async function enqueueJobs(groupId: string, bookIds: number[], type: string, priority: number): Promise<number> {
  if (bookIds.length === 0) return 0;
  await ensureJobStore();
  const ids = [...new Set(bookIds.filter(Number.isInteger))];
  if (ids.length === 0) return 0;
  const blockingTypes = FILE_READING_JOB_TYPES.includes(type) ? FILE_READING_JOB_TYPES : [type];

  return withTransaction(async client => {
    const revived = await client.query(
      `
        UPDATE book_index_jobs
        SET status = 'pending', attempts = 0, error = NULL, priority = $3,
            updated_at = now(), run_after = now()
        WHERE type = $2
          AND status = 'failed'
          AND (error IS NULL OR error NOT LIKE $4)
          AND group_id = $5
          AND book_id = ANY($1::bigint[])
        RETURNING book_id
      `,
      [ids, type, priority, PERMANENT_PATTERN, groupId],
    );

    const inserted = await client.query(
      `
        INSERT INTO book_index_jobs (book_id, group_id, type, status, attempts, priority)
        SELECT candidate, $6, $2, 'pending', 0, $3
        FROM unnest($1::bigint[]) AS candidate
        WHERE NOT EXISTS (
          SELECT 1 FROM book_index_jobs j
          WHERE j.group_id = $6 AND j.book_id = candidate AND j.type = $2
            AND j.status IN ('pending', 'running')
        )
        AND NOT EXISTS (
          SELECT 1 FROM book_index_jobs j
          WHERE j.group_id = $6
            AND j.book_id = candidate
            AND j.status = 'failed'
            AND j.error LIKE $4
            AND j.type = ANY($5::text[])
        )
        RETURNING book_id
      `,
      [ids, type, priority, PERMANENT_PATTERN, blockingTypes, groupId],
    );

    return (revived.rowCount ?? 0) + (inserted.rowCount ?? 0);
  });
}

/**
 * Takes the next batch and marks it running in the same statement. Rows another
 * worker is already claiming are stepped over rather than waited for.
 */
export async function claimJobs(limit: number): Promise<IndexJob[]> {
  await ensureJobStore();
  const rows = await query<{ id: string; book_id: number; group_id: string; type: string; attempts: number }>(
    `
      UPDATE book_index_jobs
      SET status = 'running', updated_at = now()
      WHERE id IN (
        SELECT id FROM book_index_jobs
        WHERE status = 'pending' AND run_after <= now()
        ORDER BY priority ASC, created_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, book_id, group_id, type, attempts
    `,
    [limit],
  );
  return rows.map(row => ({
    id: Number(row.id),
    groupId: row.group_id,
    bookId: Number(row.book_id),
    type: row.type,
    attempts: Number(row.attempts),
  }));
}

export async function markJobDone(jobId: number): Promise<void> {
  await query(`UPDATE book_index_jobs SET status = 'done', error = NULL, updated_at = now() WHERE id = $1`, [jobId]);
}

/** Keeps a long batch from looking abandoned to the stuck-job sweep. */
export async function touchJob(jobId: number): Promise<void> {
  await query('UPDATE book_index_jobs SET updated_at = now() WHERE id = $1', [jobId]);
}

/**
 * Records a failure. A file that is not a ZIP will not become one, so a job
 * that says so is retired at once instead of spending five retries proving it.
 */
export async function markJobFailed(job: { id: number; attempts: number }, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const attempts = job.attempts + 1;
  const permanent = message.startsWith(PERMANENT_PREFIX);
  const status = permanent || attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
  const backoffMs = Math.min(60 * 60 * 1000, 2 ** attempts * 30 * 1000);
  await query(
    `
      UPDATE book_index_jobs
      SET status = $2, attempts = $3, error = $4, updated_at = now(),
          run_after = now() + make_interval(secs => $5)
      WHERE id = $1
    `,
    [job.id, status, attempts, message.slice(0, 1000), Math.round(backoffMs / 1000)],
  );
}

/** Marks a job as deferred without counting an attempt against it. */
export async function deferJob(jobId: number, reason: string, delayMs: number): Promise<void> {
  await query(
    `UPDATE book_index_jobs SET error = $2, updated_at = now(), run_after = now() + make_interval(secs => $3) WHERE id = $1`,
    [jobId, reason, Math.round(delayMs / 1000)],
  );
}

export async function requeueStuckJobs(): Promise<number> {
  await ensureJobStore();
  const rows = await query<{ id: string }>(
    `
      UPDATE book_index_jobs
      SET status = 'pending', run_after = now()
      WHERE status = 'running'
        AND updated_at < now() - make_interval(secs => $1)
      RETURNING id
    `,
    [Math.round(STUCK_JOB_TIMEOUT_MS / 1000)],
  );
  return rows.length;
}

/**
 * Drops the pending jobs of one type on one disk.
 *
 * Scoped to the group on purpose. The analytics screen clears the queue of the
 * disk it is looking at, and the unscoped version silently cancelled the same
 * kind of work on every other disk too — a backup's embedding run, say,
 * because someone tidied the main disk's queue.
 */
export async function cancelPendingJobsByType(type: string, groupId: string): Promise<number> {
  await ensureJobStore();
  const rows = await query<{ id: string }>(
    `DELETE FROM book_index_jobs WHERE type = $1 AND status = 'pending' AND group_id = $2 RETURNING id`,
    [type, groupId],
  );
  return rows.length;
}

/** Puts failed jobs back in the queue — the way back in from the permanent guard. */
export async function retryFailedJobs(groupId: string, bookId?: number): Promise<number> {
  // Scoped to the disk, like the cancel actions above: "retry all" on one disk's
  // panel used to put every disk's failed books back in the queue — paid LLM
  // work on disks nobody was looking at — and a book id is only unique per disk.
  await ensureJobStore();
  const rows = bookId === undefined
    ? await query<{ id: string }>(
        `UPDATE book_index_jobs SET status = 'pending', attempts = 0, error = NULL, updated_at = now(), run_after = now() WHERE status = 'failed' AND group_id = $1 RETURNING id`,
        [groupId])
    : await query<{ id: string }>(
        `UPDATE book_index_jobs SET status = 'pending', attempts = 0, error = NULL, updated_at = now(), run_after = now() WHERE status = 'failed' AND group_id = $1 AND book_id = $2 RETURNING id`,
        [groupId, bookId]);
  return rows.length;
}

export async function getJobCounts(): Promise<JobCounts> {
  await ensureJobStore();
  const [totals] = await query<{ pending: string; running: string; failed_books: string }>(`
    SELECT
      COUNT(*) FILTER (WHERE status = 'pending') AS pending,
      COUNT(*) FILTER (WHERE status = 'running') AS running,
      COUNT(DISTINCT (group_id, book_id)) FILTER (WHERE status = 'failed') AS failed_books
    FROM book_index_jobs
  `);
  const byType = await query<{ type: string; count: string }>(`
    SELECT type, COUNT(*) AS count
    FROM book_index_jobs
    WHERE status IN ('pending', 'running')
    GROUP BY type
  `);

  const pendingByType: Record<string, number> = {};
  for (const row of byType) pendingByType[row.type] = Number(row.count);
  return {
    pendingJobs: Number(totals?.pending ?? 0),
    runningJobs: Number(totals?.running ?? 0),
    failedJobs: Number(totals?.failed_books ?? 0),
    pendingByType,
  };
}

/** One row per book that failed, newest first; the book's own details are
 *  looked up separately, since the library index is still SQLite. */
export async function listFailedJobs(limit: number, groupId?: string): Promise<{ items: FailedJobRow[]; total: number }> {
  await ensureJobStore();
  // The disk filter belongs in the query, before LIMIT. Filtering the page
  // afterwards let another disk's failures fill it, and the panel for this disk
  // came up short or empty — the same crowding the keyword search had.
  const scoped = groupId !== undefined && groupId !== '';
  const groupSql = scoped ? 'AND group_id = $2' : '';
  const params: unknown[] = scoped ? [limit, groupId] : [limit];
  const [totals] = await query<{ count: string }>(
    `SELECT COUNT(DISTINCT (group_id, book_id)) AS count FROM book_index_jobs WHERE status = 'failed' ${scoped ? 'AND group_id = $1' : ''}`,
    scoped ? [groupId] : []);
  const rows = await query<{ book_id: number; group_id: string; types: string[]; error: string | null; attempts: number; updated_at: Date }>(
    `
      SELECT
        book_id,
        group_id,
        array_agg(DISTINCT type) AS types,
        MAX(attempts) AS attempts,
        MAX(updated_at) AS updated_at,
        (array_agg(error ORDER BY updated_at DESC, id DESC))[1] AS error
      FROM book_index_jobs
      WHERE status = 'failed' ${groupSql}
      GROUP BY group_id, book_id
      ORDER BY MAX(updated_at) DESC
      LIMIT $1
    `,
    params,
  );
  return {
    total: Number(totals?.count ?? 0),
    items: rows.map(row => ({
      groupId: row.group_id,
      bookId: Number(row.book_id),
      types: row.types,
      error: row.error ?? '',
      attempts: Number(row.attempts),
      updatedAt: row.updated_at.getTime(),
    })),
  };
}
