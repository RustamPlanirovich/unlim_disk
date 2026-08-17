#!/usr/bin/env node
/**
 * Removes everything from .next/standalone that the server does not need.
 *
 * Next's file tracer follows filesystem reads whose path it cannot evaluate
 * statically — `loadEnvConfig(<computed dir>)` and any `fs` access built from
 * `process.cwd()` — and copies the whole matching directory into the
 * standalone output. That dragged in `data/` (gigabytes of live databases,
 * plus .env.local) and the project's source tree.
 *
 * A whitelist is used rather than a list of known offenders so that a new
 * traced path cannot silently reappear in the artifact.
 */

import fs from 'node:fs';
import path from 'node:path';

const STANDALONE = path.join(process.cwd(), '.next', 'standalone');

const KEEP = new Set([
  '.next',
  'node_modules',
  'package.json',
  'public',
  'server.js',
]);

if (!fs.existsSync(STANDALONE)) {
  console.error('prune-standalone: .next/standalone not found — did the build run?');
  process.exit(1);
}

const removed = [];
for (const entry of fs.readdirSync(STANDALONE)) {
  if (KEEP.has(entry)) continue;
  const target = path.join(STANDALONE, entry);
  fs.rmSync(target, { recursive: true, force: true });
  removed.push(entry);
}

if (removed.length > 0) {
  console.log(`prune-standalone: removed ${removed.length} stray entr${removed.length === 1 ? 'y' : 'ies'}: ${removed.join(', ')}`);
} else {
  console.log('prune-standalone: nothing to remove');
}
