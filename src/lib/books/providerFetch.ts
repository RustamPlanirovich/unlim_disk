/**
 * HTTP to the paid model APIs (chat completions, embeddings) under one deadline.
 *
 * Every call to a provider used to rely on the caller to bring a timeout, and
 * most did not: a provider that accepted the connection and then went quiet
 * hung the index worker, a user's collection request or a search for good. The
 * few callers that did set a timer cleared it as soon as `fetch` resolved —
 * which is when the *headers* arrive. The body was read afterwards with no
 * deadline at all, so a stream that stalled mid-answer hung just the same.
 *
 * Here the deadline is the provider's, not the caller's, and it covers the
 * whole exchange: the body is read before this returns, still under the same
 * signal, and handed back as a buffered Response so callers keep calling
 * `.ok`, `.json()` and `.text()` the way they did.
 */

/** Raised when a provider did not finish answering in time. */
export class ProviderTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(label: string, timeoutMs: number, options?: { cause?: unknown }) {
    super(`${label} не ответил за ${Math.round(timeoutMs / 1000)} с`, options);
    this.name = 'ProviderTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * A timeout from the environment, in milliseconds.
 *
 * Anything that is not a positive number falls back to the default: a typo in
 * the variable must not turn into "no deadline" (0) or an instant abort.
 */
export function readTimeoutMs(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.floor(parsed);
}

export interface DeadlineOptions {
  /** Names the provider in the timeout error, so the message says who was slow. */
  label: string;
  timeoutMs: number;
  /** The caller's own cancellation; the deadline applies on top of it, not instead. */
  signal?: AbortSignal;
}

// A Response with one of these statuses must not carry a body, and the
// constructor throws if given one.
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

export async function fetchWithDeadline(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  options: DeadlineOptions,
): Promise<Response> {
  // AbortSignal.timeout is never cleared on purpose: it has to stay armed
  // while the body streams in, which is exactly the phase the old timers no
  // longer covered. Its timer does not keep the process alive.
  const deadline = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  try {
    const response = await fetch(url, { ...init, signal });
    const body = await response.text();
    const headers = new Headers();
    const contentType = response.headers.get('content-type');
    if (contentType !== null) headers.set('content-type', contentType);
    return new Response(NULL_BODY_STATUSES.has(response.status) ? null : body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error) {
    // Only our own deadline is reported as a timeout. When the caller aborted,
    // the abort is theirs and goes back to them unchanged.
    if (deadline.aborted && options.signal?.aborted !== true) {
      throw new ProviderTimeoutError(options.label, options.timeoutMs, { cause: error });
    }
    throw error;
  }
}
