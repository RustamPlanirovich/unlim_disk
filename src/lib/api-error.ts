import { NextResponse } from 'next/server';
import { createLogger } from './logger';

const logger = createLogger('api');

/**
 * Returns a JSON error response with the given HTTP status and a developer-controlled message.
 * Use this for known, safe error messages (validation errors, 404s, etc.).
 */
export function apiError(status: number, message: string): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Handles an unexpected error caught in an API route:
 * - logs the full error (message + stack) internally
 * - returns a generic "Internal server error" response to the client
 *   so that Telegram SDK details, file paths, SQL schemas, etc. are never exposed.
 *
 * @param error  The caught unknown value
 * @param context  Short label identifying the route, e.g. "delete POST"
 */
export function handleApiError(error: unknown, context: string): NextResponse {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : undefined;
  logger.error(`[${context}] Unhandled error`, { message, stack });
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
}
