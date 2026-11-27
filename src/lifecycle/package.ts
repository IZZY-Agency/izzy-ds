// The running izzy-ds package's version, and the pinned command prefix every printed next step uses (Global
// Constraints, "Printed commands"): the project's own install when it is at the running version, else an exact npx.
import { readFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { packageRoot } from '../core/package-root.js';
import { readTextSafe } from '../core/safe-fs.js';
import { shellWord } from './shell.js';

// An exact version, SemVer 2.0.0 exactly (semver.org, its own suggested regular expression): no leading zero in a core
// number or in a numeric prerelease identifier, so `01.2.3` and `1.2.3-01` are refused. What `npx izzy-ds@<v>` pins, so a
// range or tag never reaches a printed command; the one validator of every kit or tool version izzy-ds checks (Codex
// review, cross item c/7: kitVersion, the devDependency pin, the impeccable record, the packageManager field).
export const EXACT_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
// The longest version a record holds, so a planted value stays short.
export const MAX_SEMVER = 64;
/** True for a strict SemVer 2.0.0 version (EXACT_VERSION) of at most MAX_SEMVER characters. */
export const isStrictSemver = (v: string): boolean => v.length <= MAX_SEMVER && EXACT_VERSION.test(v);

/** The `version` in `<pkgRoot>/package.json`; `pkgRoot` defaults to Plan 0's `packageRoot()`. */
export function kitVersion(pkgRoot: string = packageRoot()): string {
  const file = path.join(pkgRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown; version?: unknown } | null;
  if (pkg?.name !== 'izzy-ds') throw new Error(`${file} is not the izzy-ds package (name ${JSON.stringify(pkg?.name)})`);
  if (typeof pkg.version !== 'string' || !EXACT_VERSION.test(pkg.version)) {
    throw new Error(`${file}: version ${JSON.stringify(pkg.version)} is not an exact semver version`);
  }
  return pkg.version;
}

/**
 * The project-installed binary under `packageDir`, as one shell word a shell at the repo root runs (shellWord: a path
 * outside `[A-Za-z0-9@+._/-]` is quoted, though every lifecycle command gates packageDir through detect's safePackageDir
 * before it prints one).
 */
export function localCli(packageDir: string): string {
  return shellWord(packageDir === '.' ? './node_modules/.bin/izzy-ds' : `${packageDir}/node_modules/.bin/izzy-ds`);
}

/**
 * True when `<packageDir>/node_modules/.bin/izzy-ds` (`izzy-ds.cmd` on Windows, as npm, pnpm and Yarn write it there)
 * is a file, through its link when it is one, and so is the script the installed izzy-ds package's `bin` names: what
 * localCli runs. A partial install can leave the package's manifest without either (PR #21 review).
 */
export async function launcherRuns(root: string, packageDir: string): Promise<boolean> {
  const modules = path.join(root, ...(packageDir === '.' ? [] : packageDir.split('/')), 'node_modules');
  const isFile = (p: string) => stat(p).then((st) => st.isFile(), () => false);
  if (!(await isFile(path.join(modules, '.bin', process.platform === 'win32' ? 'izzy-ds.cmd' : 'izzy-ds')))) return false;
  const rel = packageDir === '.' ? 'node_modules/izzy-ds/package.json' : `${packageDir}/node_modules/izzy-ds/package.json`;
  let bin: unknown;
  try {
    bin = (JSON.parse(await readTextSafe(root, rel)) as { bin?: unknown } | null)?.bin;
  } catch {
    return false;
  }
  const script = typeof bin === 'string' ? bin : bin !== null && typeof bin === 'object' && Object.hasOwn(bin, 'izzy-ds') ? (bin as Record<string, unknown>)['izzy-ds'] : undefined;
  if (typeof script !== 'string' || script === '' || path.isAbsolute(script) || script.split(/[\\/]/).includes('..')) return false;
  return isFile(path.join(modules, 'izzy-ds', ...script.split(/[\\/]/)));
}

/**
 * The izzy-ds prefix for a printed command line: `localCli(packageDir)` when
 * `<root>/<packageDir>/node_modules/izzy-ds/package.json` exists, its version is `kitVersion(pkgRoot)` and its launcher
 * runs (launcherRuns; Codex review A3-11: a partial install leaves a manifest whose `.bin/izzy-ds` fails), otherwise
 * `npx izzy-ds@<kitVersion(pkgRoot)>`. Never an unversioned `npx izzy-ds`.
 */
export async function cliCommand(root: string, packageDir: string, pkgRoot?: string): Promise<string> {
  const version = kitVersion(pkgRoot);
  const installed = packageDir === '.' ? 'node_modules/izzy-ds/package.json' : `${packageDir}/node_modules/izzy-ds/package.json`;
  try {
    const pkg = JSON.parse(await readTextSafe(root, installed)) as { version?: unknown } | null;
    if (pkg?.version === version && (await launcherRuns(root, packageDir))) return localCli(packageDir);
  } catch {
    // Absent, unreadable, not JSON, or a packageDir that isn't a contained path: the local install can't be
    // confirmed at this version, so the pinned npx form is the one that runs the right code.
  }
  return `npx izzy-ds@${version}`;
}

/**
 * The izzy-ds prefix for a next step the developer runs from wherever they are (Codex review A1-9): cliCommand's form,
 * with the project's own install as an absolute path (`./node_modules/.bin` resolves only at the root, not from the
 * subfolder a command was run in), and, with `selectRoot` (the command was given --root, or run outside the project),
 * `--root <the project root>` after it, so the step works on the project it was planned for. The npx form stays as it
 * is: it runs this version anywhere. apply.ts's own absolute form (withCli) is this rule.
 */
export async function runnableCli(root: string, packageDir: string, pkgRoot?: string, opts: { selectRoot?: boolean } = {}): Promise<string> {
  const found = await cliCommand(root, packageDir, pkgRoot);
  const abs = path.resolve(root);
  const bin = found === localCli(packageDir) ? shellWord(path.join(abs, ...(packageDir === '.' ? [] : packageDir.split('/')), 'node_modules', '.bin', 'izzy-ds')) : found;
  return opts.selectRoot === true ? `${bin} --root ${shellWord(abs)}` : bin;
}

/**
 * A next step a planner wrote with `plain` (cliCommand's prefix, as plan.next holds it, e.g. `Then run <plain> init …`)
 * for a shell at the root, as the reader at another folder runs it: each `plain` that stands as a command word (at the
 * start or after a space, followed by a space) becomes `printed`. Any other line is returned as it is.
 */
export function asPrinted(step: string, plain: string, printed: string): string {
  if (plain === printed) return step;
  return step.split(` ${plain} `).join(` ${printed} `).replace(new RegExp(`^${plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `), `${printed} `);
}

/** True when `cwd`, the folder of the shell that reads a command's output, is not the project root (as real paths). */
export async function shellElsewhere(root: string, cwd: string | undefined): Promise<boolean> {
  if (cwd === undefined) return false;
  const [a, b] = await Promise.all([realpath(root).catch(() => path.resolve(root)), realpath(cwd).catch(() => path.resolve(cwd))]);
  return a !== b;
}

/**
 * The izzy-ds prefix of a next step printed to a shell in `cwd` (Codex review A1-9, A2-11, A4-4): the one form for init,
 * sync and apply's ways out. From the project root, cliCommand's form; from any other folder, runnableCli's with
 * `--root <the real root>` (`<abs local install> --root <root>`, or `npx izzy-ds@<v> --root <root>`), so the line pasted
 * where it was printed works on the project it was planned for. One shell word list, so it also fits after `sudo` or
 * `env …` in a way out, which a `cd <root> &&` prefix wouldn't.
 */
export async function printedCli(root: string, packageDir: string, pkgRoot: string | undefined, cwd: string | undefined): Promise<string> {
  if (!(await shellElsewhere(root, cwd))) return cliCommand(root, packageDir, pkgRoot);
  return runnableCli(await realpath(root).catch(() => path.resolve(root)), packageDir, pkgRoot, { selectRoot: true });
}

