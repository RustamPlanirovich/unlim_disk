import { loadEnvConfig } from '@next/env';
import { getProjectRoot } from './paths';

let loaded = false;

/**
 * Loads .env files from the project root.
 *
 * The root is derived by string arithmetic rather than by walking the
 * filesystem for a `.env.local` marker: Next's file tracer follows filesystem
 * reads built from `process.cwd()` and, unable to evaluate the dynamic path,
 * copies the entire matching directory into `.next/standalone` — which pulled
 * the whole source tree into the build artifact.
 */
export function loadServerEnv(): void {
  if (loaded) return;
  loaded = true;

  loadEnvConfig(getProjectRoot(), process.env['NODE_ENV'] !== 'production', console, true);
}

loadServerEnv();
