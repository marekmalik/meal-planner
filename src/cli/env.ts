import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Loads .env.local when present; variables already set in the environment win (loadEnvFile does not override). */
export function loadLocalEnv(cwd = process.cwd()): void {
  const file = join(cwd, '.env.local');
  if (existsSync(file)) process.loadEnvFile(file);
}
