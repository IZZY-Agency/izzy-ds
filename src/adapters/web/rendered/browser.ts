// Whether Playwright's headless chromium is installed for the project's own @playwright/test, found without starting a
// browser and without the network (Plan 4 Task 16). The rendered stage runs this before it builds and serves anything, so
// a machine with no browser gets one not-run unit that says what to do, not a build, a server and one error per unit.
//
// Playwright 1.64.1 keeps a browser in `<browsers root>/<name with '-' as '_'>-<revision>`: the headless shell is
// `chromium_headless_shell-<revision>`, the revision in playwright-core's browsers.json. The browsers root is
// PLAYWRIGHT_BROWSERS_PATH or npm's config of it ('0' means `<playwright-core>/.local-browsers`; a relative one is resolved
// from INIT_CWD or the runner's cwd, packageDir), else `ms-playwright` in the user's cache
// folder (`~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` on Linux, `%LOCALAPPDATA%` on Windows)
// (playwright-core/lib/coreBundle.js, `computeDefaultCacheDirectory` and the registry). playwright-core exports no API
// for the headless shell's path (`chromium.executablePath()` names the full chromium build), so its executable is looked
// up as Playwright's registry places it: the browser is installed only when that file is there (issue #32).
// When it can't be told (playwright-core isn't found from the project's @playwright/test, or its
// browsers.json isn't what this reads), the answer is "unknown" and the stage goes on: Playwright's own error stands.
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTextSafe } from '../../../core/safe-fs.js';
import { findPackage, projectBound, repoOf } from '../packages.js';
import { binOf } from '../tools.js';
import { printedWord } from '../../../lifecycle/shell.js';

export interface MissingChromium {
  /** `chromium_headless_shell-<revision>`: the folder Playwright looks for. */
  folder: string;
  /** The browsers folder it looked in. */
  root: string;
}

const HEADLESS = 'chromium-headless-shell';

// Playwright's own setting lookup (coreBundle.js getFromENV): the variable, then npm's config of it, then the package's.
function fromEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return env[name] ?? env[`npm_config_${name.toLowerCase()}`] ?? env[`npm_package_config_${name.toLowerCase()}`];
}

// The folder a relative PLAYWRIGHT_BROWSERS_PATH is resolved from: INIT_CWD (looked up the same way), else the runner's
// cwd, `dir`. null when the setting is absent, '0' or absolute: then no folder matters.
function relativeBase(env: NodeJS.ProcessEnv, dir: string): string | null {
  const own = fromEnv(env, 'PLAYWRIGHT_BROWSERS_PATH');
  if (!own || own === '0' || path.isAbsolute(own)) return null;
  return fromEnv(env, 'INIT_CWD') || dir;
}

function browsersRoot(env: NodeJS.ProcessEnv, dir: string, coreDir: string): string {
  const own = fromEnv(env, 'PLAYWRIGHT_BROWSERS_PATH');
  if (own === '0') return path.join(coreDir, '.local-browsers');
  if (own) return path.resolve(relativeBase(env, dir) ?? dir, own);
  const home = os.homedir();
  const cache = process.platform === 'darwin' ? path.join(home, 'Library', 'Caches')
    : process.platform === 'win32' ? (env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'))
    : (env.XDG_CACHE_HOME ?? path.join(home, '.cache'));
  return path.join(cache, 'ms-playwright');
}

// The headless shell's executable under its folder, per Playwright's short platform (coreBundle.js EXECUTABLE_PATHS
// 'chromium-headless-shell' and toShortPlatform; a Mac is arm64 when its CPU model says Apple, from macOS 11). null on a
// platform Playwright has no build for: the probe can't tell.
function executableIn(folder: string, env: NodeJS.ProcessEnv): string | null {
  const host = env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE;
  let short: string | null;
  if (host) short = host === 'win64' ? 'win-x64' : host.startsWith('mac') ? (host.endsWith('arm64') ? 'mac-arm64' : 'mac-x64') : host.endsWith('arm64') ? 'linux-arm64' : 'linux-x64';
  else if (process.platform === 'darwin') short = Number(os.release().split('.')[0]) >= 20 && os.cpus().some((c) => c.model.includes('Apple')) ? 'mac-arm64' : 'mac-x64';
  else if (process.platform === 'win32') short = 'win-x64';
  else if (process.platform === 'linux') short = os.arch() === 'arm64' ? 'linux-arm64' : os.arch() === 'x64' ? 'linux-x64' : null;
  else short = null;
  const tokens: Record<string, string[]> = {
    'linux-x64': ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
    'linux-arm64': ['chrome-headless-shell-linux-arm64', 'chrome-headless-shell'],
    'mac-x64': ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
    'mac-arm64': ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
    'win-x64': ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
  };
  return short === null || tokens[short] === undefined ? null : path.join(folder, ...tokens[short]!);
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
    const entry = browsers.browsers?.find((b) => b.name === HEADLESS) as { revision?: unknown; revisionOverrides?: unknown } | undefined;
    revision = entry?.revisionOverrides === undefined ? entry?.revision : undefined; // a per-platform folder this doesn't compute: unknown
  } catch {
    return null;
  }
  if (typeof revision !== 'string' || revision === '') return null;
  const folder = `${HEADLESS.replaceAll('-', '_')}-${revision}`;
  const root = browsersRoot(env, dir, core.dir);
  // installed when its executable is there, as Playwright decides (a revision folder an interrupted install left is not)
  const exe = executableIn(path.join(root, folder), env);
  if (exe === null) return null;
  try {
    if (statSync(exe).isFile()) return null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return null; // unreadable: unknown, not missing
  }
  return { folder, root };
}

/**
 * The command that installs Playwright's chromium with the project's own, pinned @playwright/test (its bin), never a bare
 * `npx playwright`, which would fetch whatever version is newest; and the folder to run it from, which matters only for
 * a relative PLAYWRIGHT_BROWSERS_PATH: the folder the runner resolves it from (`relativeBase`), else the repo root.
 * Paths are quoted for the reader's shell. Null when the bin can't be found.
 */
export async function playwrightInstallCommand(dir: string, env: NodeJS.ProcessEnv = process.env): Promise<{ from: string; command: string } | null> {
  let bin: string;
  try {
    bin = await binOf(dir, '@playwright/test', 'playwright');
  } catch {
    return null;
  }
  const repo = repoOf(dir);
  const base = relativeBase(env, dir) ?? repo;
  const posix = (p: string) => p.split(path.sep).join('/');
  const inRepo = path.relative(repo, base);
  const from = inRepo === '' ? 'the repo root' : !inRepo.startsWith('..') && !path.isAbsolute(inRepo) ? printedWord(posix(inRepo)) : printedWord(base);
  return { from, command: `node ${printedWord(posix(path.relative(base, bin)))} install chromium` };
}

/** The not-run detail of a project whose Playwright has no headless chromium. */
export async function missingChromiumDetail(dir: string, missing: MissingChromium, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const install = await playwrightInstallCommand(dir, env);
  return `Playwright's headless chromium (${missing.folder}) isn't installed in ${missing.root}, and izzy-ds never downloads a browser; ` +
    `${install === null ? "install it with the project's own Playwright (playwright install chromium)" : `install it with the project's own Playwright, from ${install.from}: ${install.command}`}, ` +
    `or run the check in the pinned Playwright image the generated web workflow uses`;
}
