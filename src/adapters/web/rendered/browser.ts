// Whether Playwright's headless chromium is installed for the project's own @playwright/test, found without starting a
// browser and without the network (Plan 4 Task 16). The rendered stage runs this before it builds and serves anything, so
// a machine with no browser gets one not-run unit that says what to do, not a build, a server and one error per unit.
//
// Playwright 1.64.1 keeps a browser in `<browsers root>/<name with '-' as '_'>-<revision>`: the headless shell is
// `chromium_headless_shell-<revision>`, the revision in playwright-core's browsers.json. The browsers root is
// PLAYWRIGHT_BROWSERS_PATH ('0' means `<playwright-core>/.local-browsers`), else `ms-playwright` in the user's cache
// folder (`~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` on Linux, `%LOCALAPPDATA%` on Windows)
// (playwright-core/lib/coreBundle.js, `computeDefaultCacheDirectory` and the registry). playwright-core exports no API
// for the headless shell's path (`chromium.executablePath()` names the full chromium build), so the folder is looked up.
// When it can't be told (playwright-core isn't found from the project's @playwright/test, or its
// browsers.json isn't what this reads), the answer is "unknown" and the stage goes on: Playwright's own error stands.
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTextSafe } from '../../../core/safe-fs.js';
import { findPackage, projectBound, repoOf } from '../packages.js';
import { binOf } from '../tools.js';

export interface MissingChromium {
  /** `chromium_headless_shell-<revision>`: the folder Playwright looks for. */
  folder: string;
  /** The browsers folder it looked in. */
  root: string;
}

const HEADLESS = 'chromium-headless-shell';

function browsersRoot(env: NodeJS.ProcessEnv, dir: string, coreDir: string): string {
  const own = env.PLAYWRIGHT_BROWSERS_PATH;
  if (own === '0') return path.join(coreDir, '.local-browsers');
  if (own !== undefined && own !== '') return path.resolve(env.INIT_CWD ?? dir, own);
  const home = os.homedir();
  const cache = process.platform === 'darwin' ? path.join(home, 'Library', 'Caches')
    : process.platform === 'win32' ? (env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'))
    : (env.XDG_CACHE_HOME ?? path.join(home, '.cache'));
  return path.join(cache, 'ms-playwright');
}

/**
 * The headless chromium folder the project's Playwright wants, when it isn't there; null when it is, or when this can't
 * tell. `dir` is the package directory (the runner's cwd).
 */
export async function missingChromium(dir: string, env: NodeJS.ProcessEnv = process.env): Promise<MissingChromium | null> {
  let core;
  try {
    // the one the runner loads: @playwright/test -> playwright -> playwright-core, each looked up from the one before (npm
    // may keep a different, newer playwright-core at the top of node_modules, for a peer such as @axe-core/playwright's)
    // (every lookup keeps the project's own read bound, so a package outside the repo is still never read)
    const bound = projectBound(dir);
    const test = await findPackage(dir, '@playwright/test', bound);
    const runner = test === null ? null : await findPackage(test.dir, 'playwright', bound);
    core = (runner === null ? null : await findPackage(runner.dir, 'playwright-core', bound)) ?? (await findPackage(dir, 'playwright-core', bound));
  } catch {
    return null;
  }
  if (core === null) return null;
  let revision: unknown;
  try {
    const browsers = JSON.parse(await readTextSafe(core.dir, 'browsers.json')) as { browsers?: { name?: unknown; revision?: unknown }[] };
    revision = browsers.browsers?.find((b) => b.name === HEADLESS)?.revision;
  } catch {
    return null;
  }
  if (typeof revision !== 'string' || revision === '') return null;
  const folder = `${HEADLESS.replaceAll('-', '_')}-${revision}`;
  const root = browsersRoot(env, dir, core.dir);
  try {
    if (statSync(path.join(root, folder)).isDirectory()) return null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return null; // unreadable: unknown, not missing
  }
  return { folder, root };
}

/**
 * The command that installs Playwright's chromium with the project's own, pinned @playwright/test (its bin, by its path
 * from the repo root), never a bare `npx playwright`, which would fetch whatever version is newest. Run it from the repo
 * root. Null when the bin can't be found.
 */
export async function playwrightInstallCommand(dir: string): Promise<string | null> {
  try {
    const bin = await binOf(dir, '@playwright/test', 'playwright');
    return `node ${path.relative(repoOf(dir), bin).split(path.sep).join('/')} install chromium`;
  } catch {
    return null;
  }
}

/** The not-run detail of a project whose Playwright has no headless chromium. */
export async function missingChromiumDetail(dir: string, missing: MissingChromium): Promise<string> {
  const command = await playwrightInstallCommand(dir);
  return `Playwright's headless chromium (${missing.folder}) isn't installed in ${missing.root}, and izzy-ds never downloads a browser; ` +
    `${command === null ? "install it with the project's own Playwright (playwright install chromium)" : `install it with the project's own Playwright, from the repo root: ${command}`}, ` +
    `or run the check in the pinned Playwright image the generated web workflow uses`;
}
