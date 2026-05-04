import { loadEnvConfig } from '@next/env';
import fs from 'fs';
import path from 'path';

let loaded = false;

function findEnvDir(): string {
  let current = process.cwd();

  for (let i = 0; i < 5; i++) {
    if (fs.existsSync(path.join(current, '.env.local')) || fs.existsSync(path.join(current, '.env'))) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return process.cwd();
}

export function loadServerEnv(): void {
  if (loaded) return;
  loaded = true;

  loadEnvConfig(findEnvDir(), process.env['NODE_ENV'] !== 'production', console, true);
}

loadServerEnv();
