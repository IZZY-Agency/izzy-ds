// Package lookups (Plan 4 Task 1; PR #13 rows 1 and 9). A leaf module: tools.ts, project.ts and the compiled check
// build on it. A package is `node_modules/<name>` in the start directory or one above it, as Node finds one, but never
// the project's own package.json (Node's self-reference), and only one izzy-ds may read: its package.json is checked
// before anything opens it (its real path in an allowed root; a regular file of at most 1 MiB), then read through
// readTextSafe (contained, no-follow, non-blocking). The package found is the one the version comes from and the one
// tools.ts loads from. Trust boundary (PR #13 re-review): node_modules as the package manager installed it is trusted,
// as the project's own build trusts it; a tool package with files committed to git is not (a pull request could plant
// one), so a tool lookup refuses it before anything reads or loads it.
import { lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { GitError, GitOwnershipError, trackedNodeModulesSync, trackedUnderSync } from '../../check/git.js';
import { CONFIG_PATH } from '../../core/config.js';
import { packageRoot } from '../../core/package-root.js';
import { readTextSafe } from '../../core/safe-fs.js';

// A package name: `name` or `@scope/name`, nothing that climbs or is absolute.
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

/** The largest package.json izzy-ds reads. */
export const MANIFEST_MAX_BYTES = 1024 * 1024;

/**
 * A bound on a package lookup: it never walks above `root`, and reads a package.json only when `allowed` lets it
 * (asked before the file is opened) and the file's real path lies in one of `readRoots` (default: `root`). With
 * `trackedIn` (a tool lookup), a package with files git tracks in that repo is refused (`PackageCommitted`).
 */
export interface PackageBound {
  root: string;
  allowed: (file: string) => boolean;
  readRoots?: readonly string[];
  trackedIn?: string;
}

/**
 * A lookup found a package whose package.json izzy-ds won't read: `file` is that package.json; `reason` says why when
 * it isn't the bound's refusal (its real path leads outside the allowed roots).
 */
export class PackageReadRefused extends Error {
  readonly file: string;
  readonly reason: string | undefined;
  constructor(file: string, reason?: string) {
    super(`package.json read refused: ${file}${reason === undefined ? '' : ` ${reason}`}`);
    this.name = 'PackageReadRefused';
    this.file = file;
    this.reason = reason;
  }
}

/** A tool package with files committed to git under node_modules: planted through the repository, not installed. */
export class PackageCommitted extends PackageReadRefused {
  readonly package: string;
  constructor(file: string, name: string) {
    super(file, 'has files committed to git under node_modules');
    this.name = 'PackageCommitted';
    this.package = name;
  }
}

/**
 * git refuses to read the repo (dubious ownership), so no tool can be checked against the index: every tool is refused
 * with this one message, which says how to mark a checkout of one's own safe. Not a PackageReadRefused, so it reaches
 * the run as itself: webToolVersions throws it, and the platform gets one compat error unit instead of one per tool.
 */
export class GitRefusedError extends Error {
  readonly repo: string;
  constructor(repo: string) {
    super(
      `git refuses to read this repository (it is owned by another user); izzy-ds needs git to check that no tool is committed under node_modules — if this checkout is yours, run: git config --global --add safe.directory ${repo}`,
    );
    this.name = 'GitRefusedError';
    this.repo = repo;
  }
}

const inside = (root: string, dir: string) => {
  const rel = path.relative(root, dir);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const realOrNull = (file: string): string | null => {
  try {
    return realpathSync.native(file);
  } catch {
    return null;
  }
};
const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};
const lexists = (file: string) => {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
};
const inNodeModules = (dir: string) => dir.split(path.sep).includes('node_modules');
let kitRoot: string | undefined;

/**
 * The repo a lookup from `dir` belongs to: the nearest directory at or above it, outside every node_modules, that
 * holds .izzy-ds/config.json (as the editor configs find their project); with none, `dir` itself.
 */
export function repoOf(dir: string): string {
  const start = path.resolve(dir);
  for (let cur = start; ; cur = path.dirname(cur)) {
    if (!inNodeModules(cur) && isFile(path.join(cur, CONFIG_PATH))) return cur;
    if (path.dirname(cur) === cur) return start;
  }
}

/**
 * The default bound of a lookup from `dir`, the one every tool lookup uses: Node's walk to the filesystem root, but a
 * package.json is read only when its real path lies in the repo (`repoOf(dir)`) or in izzy-ds's own install (its own
 * dependencies, which already run). So a package above the repo, or one linked out of it, is refused, never read; and
 * so is one with files committed to git in the repo (`trackedIn`).
 */
export function projectBound(dir: string): PackageBound {
  const repo = repoOf(dir);
  const readRoots = [repo, (kitRoot ??= packageRoot())];
  const real = readRoots.map(realOrNull).filter((r): r is string => r !== null);
  return {
    root: path.parse(path.resolve(dir)).root,
    allowed: (file) => {
      const at = realOrNull(file);
      return at === null || real.some((r) => inside(r, at)); // null: not there, so nothing is read
    },
    readRoots,
    trackedIn: repo,
  };
}

// Each package's git verdict, once per package directory and repo per run: null when nothing of it is tracked, else
// the refusal. And each repo git refused to read, asked once per run.
const verdicts = new Map<string, PackageReadRefused | null>();
const refusedRepos = new Map<string, GitRefusedError>();
const trackedSets = new Map<string, ReadonlySet<string>>();

/** Forgets the git verdicts: a check run starts here (webToolVersions, the compat comparison that comes first). */
export function resetPackageChecks(): void {
  verdicts.clear();
  refusedRepos.clear();
  trackedSets.clear();
}

/**
 * The files git tracks under the repo's node_modules directories, repo-relative POSIX and lower-cased (so a case
 * variant on a case-insensitive disk matches too): one `git ls-files` per repo per run, for tool-guard.ts's O(1)
 * checks. Empty outside a git work tree (the documented limitation). git refusing the repo (dubious ownership) throws
 * the repo's one GitRefusedError, as a tool lookup does; any other git failure in a work tree throws GitError.
 */
export function trackedNodeModuleFiles(repo: string): ReadonlySet<string> {
  const realRepo = realOrNull(repo) ?? path.resolve(repo);
  const unreadable = refusedRepos.get(realRepo);
  if (unreadable !== undefined) throw unreadable;
  let set = trackedSets.get(realRepo);
  if (set === undefined) {
    let listed: string[] | null;
    try {
      listed = trackedNodeModulesSync(realRepo);
    } catch (err) {
      if (!(err instanceof GitOwnershipError)) throw err;
      const refused = new GitRefusedError(err.repo);
      refusedRepos.set(realRepo, refused);
      throw refused;
    }
    set = new Set((listed ?? []).map((p) => p.toLowerCase()));
    trackedSets.set(realRepo, set);
  }
  return set;
}

/**
 * Throws PackageCommitted when git tracks any file of the package at `pkgDir` in `repo`. Checked at the package
 * directory as git sees it (its parent's real path, itself unresolved, so a tracked link counts) and, when it is a link,
 * at its target when that lies under a node_modules in the repo (a package manager store such as pnpm's .pnpm). A
 * directory outside the repo (izzy-ds's own install) isn't repository content and isn't asked about. Outside a git work
 * tree there is nothing to check: a documented limitation. git failing in a work tree refuses the package (fail closed);
 * git refusing the repo itself (dubious ownership) refuses every tool of that repo with one GitRefusedError.
 */
function assertNotCommitted(pkgDir: string, manifest: string, name: string, repo: string): void {
  const key = `${repo}\0${pkgDir}`;
  const unreadable = refusedRepos.get(realOrNull(repo) ?? repo);
  if (unreadable !== undefined) throw unreadable;
  let verdict = verdicts.get(key);
  if (verdict === undefined) {
    verdict = null;
    const realRepo = realOrNull(repo);
    const parent = realOrNull(path.dirname(pkgDir));
    const real = realOrNull(pkgDir);
    const rel = (abs: string) => path.relative(realRepo!, abs).split(path.sep).join('/');
    const roots = new Set<string>();
    if (realRepo !== null && parent !== null && inside(realRepo, path.join(parent, path.basename(pkgDir)))) roots.add(rel(path.join(parent, path.basename(pkgDir))));
    if (realRepo !== null && real !== null && inside(realRepo, real) && rel(real).split('/').includes('node_modules')) roots.add(rel(real));
    if (realRepo !== null && roots.size > 0) {
      try {
        const tracked = trackedUnderSync(realRepo, [...roots]);
        if (tracked !== null && tracked.length > 0) verdict = new PackageCommitted(manifest, name);
      } catch (err) {
        if (err instanceof GitOwnershipError) {
          const refused = new GitRefusedError(err.repo);
          refusedRepos.set(realRepo, refused);
          throw refused;
        }
        if (!(err instanceof GitError)) throw err;
        verdict = new PackageReadRefused(manifest, `can't be checked against git: ${err.message}`);
      }
    }
    verdicts.set(key, verdict);
  }
  if (verdict !== null) throw verdict;
}

/**
 * Where `name` is: `<d>/node_modules/<name>` for `d` = `dir`, then each directory above it, never above `bound.root`
 * (default `projectBound(dir)`): the first whose package.json exists. Nothing is opened: a package.json the bound
 * refuses throws PackageReadRefused, and so does one that isn't a regular file (a FIFO would block the open, a device
 * never ends) or is larger than MANIFEST_MAX_BYTES; with `bound.trackedIn`, a package git tracks files of throws
 * PackageCommitted.
 */
export function locatePackage(dir: string, name: string, bound: PackageBound = projectBound(dir)): { dir: string; manifest: string } | null {
  if (!PACKAGE_NAME.test(name)) return null;
  for (let cur = path.resolve(dir); ; cur = path.dirname(cur)) {
    if (!inside(bound.root, cur)) return null;
    if (path.basename(cur) !== 'node_modules') {
      const pkgDir = path.join(cur, 'node_modules', name);
      const manifest = path.join(pkgDir, 'package.json');
      if (lexists(manifest)) {
        if (!bound.allowed(manifest)) throw new PackageReadRefused(manifest);
        let st;
        try {
          st = statSync(manifest);
        } catch {
          st = null; // a link to nothing: no package here
        }
        if (st !== null) {
          if (!st.isFile()) throw new PackageReadRefused(manifest, 'is not a regular file');
          if (st.size > MANIFEST_MAX_BYTES) throw new PackageReadRefused(manifest, 'is larger than 1 MiB');
          if (bound.trackedIn !== undefined) assertNotCommitted(pkgDir, manifest, name, bound.trackedIn);
          return { dir: pkgDir, manifest };
        }
      }
    }
    if (path.dirname(cur) === cur) return null;
  }
}

// A package.json locatePackage accepted, read through readTextSafe from the read root its real path lies in. Not JSON,
// or not an object: an empty manifest (the package is still the one found, so nothing above it is used instead).
async function readManifest(manifest: string, bound: PackageBound): Promise<Record<string, unknown>> {
  const real = realOrNull(manifest);
  const at = (bound.readRoots ?? [bound.root]).map(realOrNull).find((r): r is string => r !== null && real !== null && inside(r, real));
  if (real === null || at === undefined) throw new PackageReadRefused(manifest);
  let text: string;
  try {
    text = await readTextSafe(at, path.relative(at, real).split(path.sep).join('/'));
  } catch (err) {
    throw new PackageReadRefused(manifest, `can't be read: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`);
  }
  if (Buffer.byteLength(text) > MANIFEST_MAX_BYTES) throw new PackageReadRefused(manifest, 'is larger than 1 MiB'); // it grew since
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  return json !== null && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
}

/** `locatePackage`, with the package.json read and parsed. */
export async function findPackage(dir: string, name: string, bound?: PackageBound): Promise<{ dir: string; json: Record<string, unknown> } | null> {
  const b = bound ?? projectBound(dir);
  const found = locatePackage(dir, name, b);
  return found === null ? null : { dir: found.dir, json: await readManifest(found.manifest, b) };
}

/**
 * The version in the package.json of `name` as `locatePackage` finds it from `dir` (it ignores `exports`, so a package
 * that hides its manifest still counts); null when it isn't installed or names no version. PackageReadRefused when its
 * package.json may not be read.
 */
export async function installedVersion(dir: string, name: string): Promise<string | null> {
  const found = await findPackage(dir, name);
  return typeof found?.json.version === 'string' ? found.json.version : null;
}
