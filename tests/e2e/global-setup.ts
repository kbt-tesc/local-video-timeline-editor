// @ts-nocheck -- Node-side Playwright file; @types/node is not installed, Playwright transpiles without type-checking.
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { FIXTURE_DIR, FIXTURE_NAMES } from './helpers';

/** Generates ffmpeg fixtures if any are missing. */
export default async function globalSetup() {
  const missing = FIXTURE_NAMES.filter((n) => !existsSync(path.join(FIXTURE_DIR, n)));
  if (missing.length) {
    execFileSync('bash', [path.resolve(FIXTURE_DIR, '..', 'gen.sh')], { stdio: 'inherit' });
  }
}
