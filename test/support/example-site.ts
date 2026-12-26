// The IZZY example app as `astro build` writes it, for tests that render its real components (izzy-site.slow.test.ts,
// reflow.slow.test.ts). It needs the example installed (`npm ci --prefix examples/izzy/web`).
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { packageRoot } from '../../src/core/package-root.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { withUserStateLock } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';

const run = promisify(execFile);

export const EXAMPLE_APP = path.join(packageRoot(), 'examples/izzy/web');

/**
 * A new temporary folder beside the checkout, not in the OS temp folder: Astro moves its prerendered assets into the
 * output folder with a rename, which fails across devices (EXDEV), and a CI container's /tmp is another device than its
 * workspace.
 */
export function besideCheckout(prefix: string): string {
  return tempDir(prefix, cacheFolder());
}
function cacheFolder(): string {
  const beside = path.join(packageRoot(), 'node_modules', '.cache', 'izzy-ds-tests');
  mkdirSync(beside, { recursive: true });
  return beside;
}

/**
 * Runs `astro build` in the example as a developer's shell would: without the pseudo flag (unless `pseudo`) and without
 * the variables vitest sets for its own Vite (BASE_URL among them, which would override the config's base). Builds take
 * turns: Astro prerenders into <app>/.astro whatever its output folder, so two test files building at once take each
 * other's files (ENOENT on a rename). The kit's lock waits 10 s, less than a slow runner's build, so it is asked again.
 */
export async function buildExample(args: string[], pseudo = false): Promise<void> {
  const vitestVars = new Set(['IZZY_DS_PSEUDO', 'BASE_URL', 'MODE', 'DEV', 'PROD', 'SSR', 'NODE_ENV', 'TEST']);
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !vitestVars.has(k) && !k.startsWith('VITEST')));
  const env = { ...rest, ASTRO_TELEMETRY_DISABLED: '1', ...(pseudo ? { IZZY_DS_PSEUDO: '1' } : {}) };
  const build = () => run(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build', ...args], { cwd: EXAMPLE_APP, env, timeout: 110_000 });
  for (const deadline = Date.now() + 120_000; ; ) {
    try {
      await withUserStateLock(cacheFolder(), 'example-build', build);
      return;
    } catch (err) {
      if (!(err instanceof PlanError && err.code === 'locked') || Date.now() > deadline) throw err;
    }
  }
}
