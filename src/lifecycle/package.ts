// The running izzy-ds package's version, and the pinned command prefix every printed next step uses (Global
// Constraints, "Printed commands"): the project's own install when it is at the running version, else an exact npx.
import { readFileSync } from 'node:fs';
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
 * The izzy-ds prefix for a printed command line: `localCli(packageDir)` when
 * `<root>/<packageDir>/node_modules/izzy-ds/package.json` exists and its version is `kitVersion(pkgRoot)`, otherwise
 * `npx izzy-ds@<kitVersion(pkgRoot)>`. Never an unversioned `npx izzy-ds`.
 */
export async function cliCommand(root: string, packageDir: string, pkgRoot?: string): Promise<string> {
  const version = kitVersion(pkgRoot);
  const installed = packageDir === '.' ? 'node_modules/izzy-ds/package.json' : `${packageDir}/node_modules/izzy-ds/package.json`;
  try {
    const pkg = JSON.parse(await readTextSafe(root, installed)) as { version?: unknown } | null;
    if (pkg?.version === version) return localCli(packageDir);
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

