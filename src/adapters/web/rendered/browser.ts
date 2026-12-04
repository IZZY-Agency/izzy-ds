// Whether Playwright's headless chromium is installed for the project's own @playwright/test, found without starting a
// browser and without the network (Plan 4 Task 16). The rendered stage runs this before it builds and serves anything, so
// a machine with no browser gets one not-run unit that says what to do, not a build, a server and one error per unit.
//
// Playwright 1.64.1 keeps a browser in `<browsers root>/<name with '-' as '_'>-<revision>`: the headless shell is
// `chromium_headless_shell-<revision>`, the revision in playwright-core's browsers.json. The browsers root is
// computed exactly as the pinned playwright-core computes it (registryDirectory below, which cites the lines). playwright-core exports no API
// for the headless shell's path (`chromium.executablePath()` names the full chromium build), so its executable is looked
// up as Playwright's registry places it: the browser is installed only when that file is there (issue #32).
// When it can't be told (playwright-core isn't found from the project's @playwright/test, or its
// browsers.json isn't what this reads), the answer is "unknown" and the stage goes on: Playwright's own error stands.
import { realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTextSafe } from '../../../core/safe-fs.js';
import { findPackage, projectBound, repoOf } from '../packages.js';
import { binOf } from '../tools.js';
import { printedWord, printShell, type PrintShell } from '../../../lifecycle/shell.js';

export interface MissingChromium {
  /** `chromium_headless_shell-<revision>`: the folder Playwright looks for. */
  folder: string;
  /** The browsers folder it looked in. */
  root: string;
}

const HEADLESS = 'chromium-headless-shell';

// Playwright's own setting lookup (coreBundle.js getFromENV, lines 8835-8840): the variable, then npm's config of it,
// then the package's; only an absent one (undefined) falls through, so an empty one is the answer.
function fromEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  let v = env[name];
  v = v === undefined ? env[`npm_config_${name.toLowerCase()}`] : v;
  return v === undefined ? env[`npm_package_config_${name.toLowerCase()}`] : v;
}

/**
 * The browsers folder the pinned Playwright (1.64.1) computes in a process whose environment is `env` and whose working
 * directory is `cwd`, as playwright-core/lib/coreBundle.js does it: `computeDefaultCacheDirectory` (lines 34009-34016,
 * each default taken only when the variable is truthy, so an empty one falls back) and `registryDirectory` (lines
 * 34465-34477: PLAYWRIGHT_BROWSERS_PATH '0' is `<playwright-core>/.local-browsers`, another non-empty value is itself,
 * else `<cache>/ms-playwright`; any relative result is resolved from INIT_CWD, when non-empty, else the cwd, and a
 * relative INIT_CWD from the cwd). `coreDir` is playwright-core's real folder (Node's `packageRoot`). null on a platform
 * Playwright has no cache folder for (it throws there). Shared by the probe and the printed repair command.
 */
export function registryDirectory(env: NodeJS.ProcessEnv, cwd: string, coreDir: string, platform: NodeJS.Platform = process.platform): string | null {
  const own = fromEnv(env, 'PLAYWRIGHT_BROWSERS_PATH');
  let dir: string;
  if (own === '0') dir = path.join(coreDir, '.local-browsers');
  else if (own) dir = own;
  else {
    const home = os.homedir();
    const cache = platform === 'linux' ? env.XDG_CACHE_HOME || path.join(home, '.cache')
      : platform === 'darwin' ? path.join(home, 'Library', 'Caches')
      : platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
      : null;
    if (cache === null) return null;
    dir = path.join(cache, 'ms-playwright');
  }
  return path.isAbsolute(dir) ? dir : path.resolve(cwd, fromEnv(env, 'INIT_CWD') || cwd, dir);
}

// The variables npm (or another package manager's script runner) gives a script and a shell the reader pastes into
// doesn't have: every npm_* setting and INIT_CWD.
const shellEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !/^npm_/i.test(k) && k !== 'INIT_CWD'));

const real = (dir: string): string => realpathSync.native(dir);

/**
 * playwright-core's real folder as the runner (`@playwright/test` in `dir`) loads it: Node follows each package's link to
 * its real folder and resolves its dependencies from there (a pnpm store folder), so each lookup starts from the real
 * folder of the one before, under the project's own read bound. null when it can't be identified: the answer is then
 * "unknown", never another copy's (PR #47 review W09).
 */
async function runnerCore(dir: string, root: string): Promise<string | null> {
  try {
    const bound = projectBound(dir, root);
    const test = await findPackage(dir, '@playwright/test', bound);
    const runner = test === null ? null : await findPackage(real(test.dir), 'playwright', bound);
    const core = runner === null ? null : await findPackage(real(runner.dir), 'playwright-core', bound);
    return core === null ? null : real(core.dir);
  } catch {
    return null;
  }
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
export async function missingChromium(dir: string, env: NodeJS.ProcessEnv = process.env, repo: string = repoOf(dir)): Promise<MissingChromium | null> {
  const coreDir = await runnerCore(dir, repo);
  if (coreDir === null) return null;
  let revision: unknown;
  try {
    const browsers = JSON.parse(await readTextSafe(coreDir, 'browsers.json')) as { browsers?: { name?: unknown; revision?: unknown }[] };
    const entry = browsers.browsers?.find((b) => b.name === HEADLESS) as { revision?: unknown; revisionOverrides?: unknown } | undefined;
    revision = entry?.revisionOverrides === undefined ? entry?.revision : undefined; // a per-platform folder this doesn't compute: unknown
  } catch {
    return null;
  }
  if (typeof revision !== 'string' || revision === '') return null;
  const folder = `${HEADLESS.replaceAll('-', '_')}-${revision}`;
  const root = registryDirectory(env, dir, coreDir); // the runner's cwd is the package directory
  if (root === null) return null;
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
 * `npx playwright`, which would fetch whatever version is newest, run from the repo root (`from`). When the browsers
 * folder the runner uses (registryDirectory, with the run's environment, from packageDir) isn't the one the same
 * command would use pasted in the reader's shell (no npm_* settings, no INIT_CWD, from the repo root), the command sets
 * PLAYWRIGHT_BROWSERS_PATH to it, in the reader's shell's syntax. The script path always starts with `./` or `../`, so
 * Node never reads a package folder named `-x` as an option. Words are quoted for the reader's shell (PR #47 review
 * W10). Null when the bin can't be found.
 */
export async function playwrightInstallCommand(
  dir: string, env: NodeJS.ProcessEnv = process.env, shell: PrintShell = printShell(), repo: string = repoOf(dir),
): Promise<{ from: string; command: string } | null> {
  let bin: string;
  try {
    bin = await binOf(dir, '@playwright/test', 'playwright', repo);
  } catch {
    return null;
  }
  const rel = path.relative(repo, bin).split(path.sep).join('/');
  const script = rel.startsWith('../') ? rel : `./${rel}`;
  const coreDir = await runnerCore(dir, repo);
  const runs = coreDir === null ? null : registryDirectory(env, dir, coreDir);
  const pasted = coreDir === null ? null : registryDirectory(shellEnv(env), repo, coreDir);
  const word = (w: string) => printedWord(w, shell);
  const install = `node ${word(script)} install chromium`;
  if (runs === null || runs === pasted) return { from: 'the repo root', command: install };
  const command = shell === 'powershell'
    ? `$env:PLAYWRIGHT_BROWSERS_PATH=${word(runs)}; ${install}`
    : `PLAYWRIGHT_BROWSERS_PATH=${word(runs)} ${install}`;
  return { from: 'the repo root', command };
}

/** The not-run detail of a project whose Playwright has no headless chromium. */
export async function missingChromiumDetail(dir: string, missing: MissingChromium, env: NodeJS.ProcessEnv = process.env, root: string = repoOf(dir)): Promise<string> {
  const install = await playwrightInstallCommand(dir, env, undefined, root);
  return `Playwright's headless chromium (${missing.folder}) isn't installed in ${missing.root}, and izzy-ds never downloads a browser; ` +
    `${install === null ? "install it with the project's own Playwright (playwright install chromium)" : `install it with the project's own Playwright, from ${install.from}: ${install.command}`}, ` +
    `or run the check in the pinned Playwright image the generated web workflow uses`;
}
