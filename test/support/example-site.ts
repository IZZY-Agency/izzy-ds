// The IZZY example app as `astro build` writes it, for tests that render its real components (izzy-site.slow.test.ts,
// reflow.slow.test.ts). It needs the example installed (`npm ci --prefix examples/izzy/web`).
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { packageRoot } from '../../src/core/package-root.js';
import { tempDir } from '../helpers/temp.js';

const run = promisify(execFile);

export const EXAMPLE_APP = path.join(packageRoot(), 'examples/izzy/web');

/**
 * A new temporary folder for a build of the example, inside the app (in its node_modules, which git ignores and no build
 * reads), not in the OS temp folder. Astro prerenders into the output folder only when that is inside its working
 * directory, else into the one <app>/.astro, where two builds at once take each other's files (ENOENT on a rename): so
 * each build has a work folder of its own, and one that was killed blocks no other. The prerendered code also finds the
 * app's packages from there, and Astro's rename into the output folder never crosses devices (EXDEV).
 */
export function exampleFolder(prefix: string): string {
  const cache = path.join(EXAMPLE_APP, 'node_modules', '.cache', 'izzy-ds-tests');
  mkdirSync(cache, { recursive: true });
  return tempDir(prefix, cache);
}

/**
 * `astro build` of the example into `out`, an exampleFolder or a folder in one, as a developer's shell would run it: without the pseudo
 * flag (unless `pseudo`) and without the variables vitest sets for its own Vite (BASE_URL among them, which would override
 * the config's base). `args` are more of Astro's.
 */
export function exampleBuild(out: string, args: string[] = [], pseudo = false) {
  const vitestVars = new Set(['IZZY_DS_PSEUDO', 'BASE_URL', 'MODE', 'DEV', 'PROD', 'SSR', 'NODE_ENV', 'TEST']);
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !vitestVars.has(k) && !k.startsWith('VITEST')));
  const env = { ...rest, ASTRO_TELEMETRY_DISABLED: '1', ...(pseudo ? { IZZY_DS_PSEUDO: '1' } : {}) };
  return {
    file: process.execPath, args: ['node_modules/astro/bin/astro.mjs', 'build', '--outDir', out, ...args],
    options: { cwd: EXAMPLE_APP, env, timeout: 110_000 },
  };
}
export async function buildExample(...build: Parameters<typeof exampleBuild>): Promise<void> {
  const { file, args, options } = exampleBuild(...build);
  await run(file, args, options);
}

/** Where a build of the example has its gallery's states, a folder for each component. */
export const EXAMPLE_STATES = 'en/izzy-ds/states';

/** Makes a page for `<component>/<name>` in the build `site`, a test input: the page of the state `from` with `find` replaced by `put`. */
export function statePage(site: string, component: string, from: string, name: string, find: string, put: string): void {
  const page = (state: string) => path.join(site, EXAMPLE_STATES, component, state, 'index.html');
  const html = readFileSync(page(from), 'utf8');
  if (!html.includes(find)) throw new Error(`${component}/${from} has no ${find}`);
  mkdirSync(path.dirname(page(name)));
  writeFileSync(page(name), html.replace(find, () => put));
}
