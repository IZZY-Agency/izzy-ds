// Read-only detection (Plan 3 Task 4): which agents and platforms a repo has, and which package manager installs in
// its package directory. Nothing here writes. It is also the one gate on `packageDir` (safePackageDir), which later lands
// in run steps, hook and CI command text and printed commands: init (planWire and planSetup, through detectPackageManager,
// and assertPackageDir on the config's value before its first use) and sync (assertPackageDir on the config's value) gate
// it before they use it, and so must every later lifecycle command. The CI workflow renderer and the config schema accept
// more than this gate does (any isRepoPath); the commands never hand them more (PR #21 review).
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Adapter } from '../core/adapter.js';
import { readTextCapped } from '../core/safe-fs.js';
import type { PackageManager } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { escapeControls } from './plan/diff.js';
import { isKitAuthoredPath } from './plan/paths.js';
import { PlanError } from './plan/types.js';
import type { AgentId } from './plan/types.js';

const isDirectory = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);

/** The agents whose marker is in `root`, in a fixed order; [] when none is found. */
export async function detectAgents(root: string): Promise<AgentId[]> {
  const at = (rel: string) => path.join(root, rel);
  const [claude, claudeMd, codex, agentsMd, cursor] = await Promise.all([
    isDirectory(at('.claude')),
    isFile(at('CLAUDE.md')),
    isDirectory(at('.codex')),
    isFile(at('AGENTS.md')),
    isDirectory(at('.cursor')),
  ]);
  const found: AgentId[] = [];
  if (claude || claudeMd) found.push('claude-code');
  if (codex || agentsMd) found.push('codex');
  if (cursor) found.push('cursor');
  return found;
}

/** The platforms whose adapter detects the repo, in the adapters' order. */
export async function detectPlatforms(root: string, adapters: readonly Adapter[]): Promise<Platform[]> {
  const found: Platform[] = [];
  for (const adapter of adapters) {
    if (!found.includes(adapter.platform) && (await adapter.detect(root))) found.push(adapter.platform);
  }
  return found;
}

export class PackageManagerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PackageManagerError';
  }
}

export interface PackageManagerInfo {
  pm: PackageManager;
  lockfile: string; // repo-relative
  packageManagerField: string | null; // package.json's `packageManager`, when it is a string
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;
// What a pnpm or Yarn package.json must say for Corepack: the tool and an exact version, with its optional hash.
// `<pnpm|yarn>@<x.y.z>` with Corepack's optional `+sha<n>.<hex>`; the version core strict SemVer (package.ts, c/7)
const PACKAGE_MANAGER_FIELD = /^(pnpm|yarn)@(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(\+sha\d+\.[0-9a-f]+)?$/;
const LOCKFILES = ['bun.lock', 'bun.lockb', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'] as const;
const SHRINKWRAP = 'npm-shrinkwrap.json';
const shrinkwrapRefusal = (rel: (name: string) => string) =>
  `${rel(SHRINKWRAP)} isn't supported in izzy-ds 0.1 (npm reads and rewrites it instead of ${rel('package-lock.json')}); replace it with ${rel('package-lock.json')}`;
const LOCKFILE_OF: Readonly<Record<PackageManager, string>> = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', 'yarn-classic': 'yarn.lock', 'yarn-berry': 'yarn.lock' };

// `.` or `/`-joined segments of letters, digits, `.`, `_` and `-`, none of them `.` or `..`. The first character is never
// `-` either: the package manager would read `--prefix -x` as a flag, and the allowlist passes the directory as one.
// No segment ends in `.` or is a Windows device name (isKitAuthoredPath, the rule kit paths follow): Windows drops a
// trailing dot (`web.` is `web`) and opens the device for `nul` or `con.txt`.
// It also holds neither word the CI workflow renderer refuses (ci/workflow.ts: the hygiene gate refuses any workflow
// whose text holds them), so a packageDir that passes here also renders in the workflow scaffold writes (PR #21 review).
const CI_REFUSED_WORDS = ['secrets.', 'id-token'] as const;
function safePackageDir(dir: string): boolean {
  if (dir === '.') return true;
  if (dir.startsWith('-')) return false;
  return dir.split('/').every((s) => SEGMENT.test(s) && s !== '.' && s !== '..') && isKitAuthoredPath(dir);
}
// Why `dir` fails the gate, or null when it passes.
function packageDirProblem(dir: string): string | null {
  if (!safePackageDir(dir)) {
    return `packageDir ${escapeControls(dir)} must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-'`;
  }
  const word = CI_REFUSED_WORDS.find((w) => dir.includes(w));
  return word === undefined
    ? null
    : `packageDir ${dir} can't hold \`${word}\`: the CI hygiene rules refuse any workflow whose text holds it; move the package to another folder`;
}

/**
 * The packageDir gate alone (see the header), for a command that uses a packageDir before, or without, detecting its
 * package manager: PlanError('invalid') naming the rule, with `where` the value came from (such as the config file).
 */
export function assertPackageDir(packageDir: string, where?: string): void {
  const problem = packageDirProblem(packageDir);
  if (problem !== null) throw new PlanError('invalid', `${problem}${where === undefined ? '' : ` (in ${where})`}`);
}

// `packageDir` as the file system resolves it, when that is not the way it is spelled (a symlinked folder, a symlink on
// the way, or another spelling a case- or normalization-insensitive volume reaches: `link` false): the repo-relative
// real path, or the absolute one when it leaves the repository. null when the folder is the one spelled, or absent.
async function linkedTo(root: string, dir: string): Promise<{ real: string; inside: boolean; link: boolean } | null> {
  if (dir === '.') return null;
  const base = await realpath(root);
  const real = await realpath(path.join(base, ...dir.split('/'))).catch(() => null);
  if (real === null || real === path.join(base, ...dir.split('/'))) return null;
  let link = false;
  const parts = dir.split('/');
  for (let i = 1; i <= parts.length && !link; i++) link = (await lstat(path.join(base, ...parts.slice(0, i))).catch(() => null))?.isSymbolicLink() ?? false;
  const rel = path.relative(base, real);
  if (rel === '') return { real: '.', inside: true, link };
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { real, inside: false, link };
  return { real: rel.split(path.sep).join('/'), inside: true, link };
}

// What detection reads (package.json, .yarnrc.yml) is read never past this (PR #21 review); a file past it is refused
// naming its size, never taken for one that is missing or says something else. planWire reads package.json through it.
export const DETECT_MAX = 1024 * 1024;
/** `rel`'s text, read never past DETECT_MAX; PackageManagerError naming the size past it. Absence and other read errors pass through. */
export async function boundedText(root: string, rel: string): Promise<string> {
  const read = await readTextCapped(root, rel, DETECT_MAX);
  if (read.tooLarge) throw new PackageManagerError(`${rel} is larger than 1 MiB, the most izzy-ds reads of it; make it smaller`);
  return read.text;
}

// The `nodeLinker` a `.yarnrc.yml` sets: its value, undefined when the file doesn't set it, or null when the file isn't
// YAML (then the linker can't be shown to be one that makes node_modules/izzy-ds). A file that can't be read (too
// large, a link out of the repository) is refused naming it (PR #21 review), never taken for Plug'n'Play.
async function nodeLinkerIn(root: string, rel: string): Promise<unknown> {
  let text: string;
  try {
    text = await boundedText(root, rel);
  } catch (e) {
    if (e instanceof PackageManagerError) throw e;
    const why = (e as NodeJS.ErrnoException | null)?.code ?? (e instanceof Error ? e.message : String(e));
    throw new PackageManagerError(`${rel} can't be read (${escapeControls(why)}); make it a plain file inside the repository`);
  }
  try {
    const doc: unknown = parseYaml(text);
    return doc !== null && typeof doc === 'object' && Object.hasOwn(doc, 'nodeLinker') ? (doc as Record<string, unknown>).nodeLinker : undefined;
  } catch {
    return null;
  }
}

// Yarn reads `.yarnrc.yml` in the folder it runs in and in every parent folder, and the nearer file's setting wins
// (yarnpkg.com/configuration/yarnrc and the changelog, Context7 `/websites/yarnpkg`). True when the nearest file
// between packageDir and the repository root that sets `nodeLinker` sets `node-modules` or `pnpm`, the two linkers
// that create node_modules/izzy-ds; false for none (Plug'n'Play, Berry's default), `pnp`, or an unreadable file met first.
async function yarnLinkerOk(root: string, packageDir: string): Promise<boolean> {
  const segments = packageDir === '.' ? [] : packageDir.split('/');
  for (let depth = segments.length; depth >= 0; depth--) {
    const rel = [...segments.slice(0, depth), '.yarnrc.yml'].join('/');
    if (!(await isFile(path.join(root, rel)))) continue;
    const linker = await nodeLinkerIn(root, rel);
    if (linker === undefined) continue;
    return linker === 'node-modules' || linker === 'pnpm';
  }
  return false;
}

// The major version of a valid `yarn@<x.y.z>` packageManager field, or null for any other value.
function yarnMajor(field: string | null): number | null {
  if (field === null || !PACKAGE_MANAGER_FIELD.test(field) || !field.startsWith('yarn@')) return null;
  return Number(/^yarn@(\d+)\./.exec(field)![1]);
}

/**
 * The package manager of the package directory, by its lockfile (`package-lock.json` npm, `pnpm-lock.yaml` pnpm,
 * `yarn.lock` Yarn: classic for a `yarn@1.x.y` packageManager field, Berry for 2 or higher; with no valid field, Berry
 * when `.yarnrc.yml` is in packageDir, else classic). Reads under `<root>/<packageDir>`, and for Berry the
 * `.yarnrc.yml` of each folder from there up to the root. Throws
 * PackageManagerError, with a message that names the way out, for an unsafe or linked packageDir, no lockfile, Bun,
 * several lockfiles, Plug'n'Play and a pnpm or Yarn project without an exact `packageManager` field.
 */
export async function detectPackageManager(root: string, packageDir = '.'): Promise<PackageManagerInfo> {
  const problem = packageDirProblem(packageDir);
  if (problem !== null) throw new PackageManagerError(problem);
  const linked = await linkedTo(root, packageDir);
  if (linked !== null) {
    throw new PackageManagerError(
      !linked.link && linked.inside
        ? `packageDir ${packageDir} is spelled ${escapeControls(linked.real)} on disk; set packageDir to ${escapeControls(linked.real)}`
        : linked.inside
        ? `packageDir ${packageDir} is a symlink to ${escapeControls(linked.real)}; set packageDir to ${escapeControls(linked.real)}`
        : `packageDir ${packageDir} is a symlink to ${escapeControls(linked.real)}, outside the repository`,
    );
  }
  const rel = (name: string) => (packageDir === '.' ? name : `${packageDir}/${name}`);
  const dir = path.join(root, ...(packageDir === '.' ? [] : packageDir.split('/')));
  // A lockfile is taken as it is named: the install rewrites it in place, and through a symlink it would rewrite the
  // file the link leads to (another project's, perhaps outside the repository), so a linked one is refused (PR #21 review).
  const present: (typeof LOCKFILES)[number][] = [];
  for (const name of [...LOCKFILES, SHRINKWRAP] as const) {
    const st = await lstat(path.join(dir, name)).catch(() => null);
    if (st?.isSymbolicLink()) throw new PackageManagerError(`${rel(name)} is a symlink; the install rewrites it through the link, so make it a plain file`);
    if (name === SHRINKWRAP) {
      // npm reads and writes npm-shrinkwrap.json in preference to package-lock.json (docs.npmjs.com, npm-shrinkwrap-json)
      if (st !== null) throw new PackageManagerError(shrinkwrapRefusal(rel));
    } else if (st?.isFile()) present.push(name as (typeof LOCKFILES)[number]);
  }

  if (present.includes('bun.lock') || present.includes('bun.lockb')) throw new PackageManagerError("Bun isn't supported in izzy-ds 0.1");
  if (present.length === 0) {
    throw new PackageManagerError(
      'no lockfile found; izzy-ds installs as a pinned dev dependency, so create one first (npm install, pnpm install or yarn install)',
    );
  }
  if (present.length > 1) throw new PackageManagerError(`several lockfiles found (${present.join(', ')}); keep the one your team uses`);
  const lock = present[0]!;

  let field: string | null = null;
  try {
    const pkg: unknown = JSON.parse(await boundedText(root, rel('package.json')));
    const value = pkg !== null && typeof pkg === 'object' && Object.hasOwn(pkg, 'packageManager') ? (pkg as Record<string, unknown>).packageManager : undefined;
    if (typeof value === 'string') field = value;
  } catch (e) {
    if (e instanceof PackageManagerError) throw e; // past the cap: named, never read as a missing field
    // no package.json, or one that isn't JSON: no field; only pnpm and Yarn need one
  }

  let pm: PackageManager = lock === 'package-lock.json' ? 'npm' : 'pnpm';
  if (lock === 'yarn.lock') {
    // Corepack runs the version the field names, so its major decides: Yarn 1 ignores .yarnrc.yml, and Yarn 2+ is
    // Berry with or without one. Without a valid field the file decides, and the field check below refuses anyway.
    const major = yarnMajor(field);
    pm = major !== null ? (major >= 2 ? 'yarn-berry' : 'yarn-classic') : (await isFile(path.join(dir, '.yarnrc.yml'))) ? 'yarn-berry' : 'yarn-classic';
    if (pm === 'yarn-berry' && !(await yarnLinkerOk(root, packageDir))) {
      throw new PackageManagerError("Yarn Plug'n'Play isn't supported in 0.1; set nodeLinker: node-modules (or pnpm) in .yarnrc.yml");
    }
  }
  if (pm !== 'npm') {
    const tool = pm === 'pnpm' ? 'pnpm' : 'yarn';
    if (field === null || !PACKAGE_MANAGER_FIELD.test(field) || !field.startsWith(`${tool}@`)) {
      throw new PackageManagerError(
        `add "packageManager": "${tool}@<exact version>" to ${rel('package.json')} so CI installs that exact version through Corepack`,
      );
    }
  }
  return { pm, lockfile: rel(lock), packageManagerField: field };
}

/**
 * The check an install runs right before it starts (apply, and a resumed apply: Codex A3-1, re-check R2-5, R3-3, R3-5), by
 * the rules detection planned it under, so the install rewrites only the lockfile the plan named, in the folder the plan
 * named: packageDir is still the folder its spelling names (no symlink on any component, not reached through another
 * spelling, inside the repository); the lockfile detection chose for `pm` is still a plain file there; and detection, run
 * again (detectPackageManager: no competing lockfile, such as a yarn.lock beside package-lock.json, no
 * npm-shrinkwrap.json, the same package manager), still chooses `pm`. PlanError('stale') naming what changed otherwise.
 * Returns the package dir's absolute path as checked (under the root's real path), the one folder the install starts in
 * or names.
 */
export async function assertInstallTarget(root: string, packageDir: string, pm: PackageManager): Promise<string> {
  const stale = (why: string) => new PlanError('stale', `${why}; plan the command again`);
  const problem = packageDirProblem(packageDir);
  if (problem !== null) throw stale(problem);
  const linked = await linkedTo(root, packageDir);
  if (linked !== null) {
    throw stale(
      linked.link
        ? `packageDir ${packageDir} is a symlink to ${escapeControls(linked.real)} now${linked.inside ? '' : ', outside the repository'}`
        : `packageDir ${packageDir} is spelled ${escapeControls(linked.real)} on disk now`,
    );
  }
  const rel = (name: string) => (packageDir === '.' ? name : `${packageDir}/${name}`);
  const dir = path.join(await realpath(root), ...(packageDir === '.' ? [] : packageDir.split('/')));
  const lock = LOCKFILE_OF[pm];
  const st = await lstat(path.join(dir, lock)).catch(() => null);
  if (st === null || !st.isFile()) throw stale(`${rel(lock)} isn't a plain file any more`);
  if (pm === 'npm' && (await lstat(path.join(dir, SHRINKWRAP)).catch(() => null)) !== null) {
    throw stale(`${rel(SHRINKWRAP)} is there now and npm would rewrite it instead of ${rel(lock)}`);
  }
  let now: PackageManagerInfo;
  try {
    now = await detectPackageManager(root, packageDir);
  } catch (e) {
    if (e instanceof PackageManagerError) throw stale(`${rel(lock)} was planned, but now ${e.message}`);
    throw e;
  }
  if (now.pm !== pm) throw stale(`${rel(lock)} was planned for ${pm}, but ${packageDir === '.' ? 'the project' : packageDir} is a ${now.pm} project now`);
  return dir;
}
