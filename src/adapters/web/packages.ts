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
import { GitError, GitOwnershipError, trackedNodeModulesSync } from '../../check/git.js';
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

// Each repo git refused to read, and each repo's tracked node_modules files: one git call per repo per run.
const refusedRepos = new Map<string, GitRefusedError>();
const trackedSets = new Map<string, ReadonlySet<string>>();

/** Forgets the git verdicts: a check run starts here (webToolVersions, the compat comparison that comes first). */
export function resetPackageChecks(): void {
  refusedRepos.clear();
  trackedSets.clear();
}

/**
 * A repo-relative path as a case-insensitive disk compares it: NFC, then case-folded (upper- then lower-casing, so `ß`
 * and `SS` agree). The index may name a file in another case or normalisation than the folder that holds it (macOS
 * and Windows check it out into the same folder), so tracked paths and disk paths are compared folded.
 */
export function foldPath(p: string): string {
  return p.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}

/**
 * The files git tracks under the repo's node_modules directories (`:(glob,icase)`, so `NODE_MODULES/…` counts),
 * repo-relative POSIX and folded (`foldPath`): one `git ls-files` per repo per run, for the package check here and
 * tool-guard.ts's O(1) checks. Empty outside a git work tree (the documented limitation). git refusing the repo (dubious ownership) throws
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
    set = new Set((listed ?? []).map(foldPath));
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
  const realRepo = realOrNull(repo);
  if (realRepo === null) return;
  const parent = realOrNull(path.dirname(pkgDir));
  const real = realOrNull(pkgDir);
  const rel = (abs: string) => path.relative(realRepo, abs).split(path.sep).join('/');
  const roots = new Set<string>();
  if (parent !== null && inside(realRepo, path.join(parent, path.basename(pkgDir)))) roots.add(foldPath(rel(path.join(parent, path.basename(pkgDir)))));
  if (real !== null && inside(realRepo, real) && rel(real).split('/').includes('node_modules')) roots.add(foldPath(rel(real)));
  if (roots.size === 0) return;
  let tracked: ReadonlySet<string>;
  try {
    tracked = trackedNodeModuleFiles(realRepo); // GitRefusedError, the repo's one, propagates
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    throw new PackageReadRefused(manifest, `can't be checked against git: ${err.message}`);
  }
  for (const root of roots) if (coveredByTracked(tracked, root) || trackedBelow(tracked, root)) throw new PackageCommitted(manifest, name);
}

/**
 * Whether a tracked entry covers the folded repo-relative `rel`: the path itself or any of its ancestors is tracked. A
 * gitlink (a submodule), a tracked link or a tracked file is one entry, and everything beneath it is its content, so a
 * prefix counts as much as the path. One lookup per path segment.
 */
export function coveredByTracked(tracked: ReadonlySet<string>, rel: string): boolean {
  for (let at = rel.indexOf('/'); at !== -1; at = rel.indexOf('/', at + 1)) if (tracked.has(rel.slice(0, at))) return true;
  return tracked.has(rel);
}
// Whether any tracked entry lies beneath the folded `root` (a package folder holding a committed file).
const trackedBelow = (tracked: ReadonlySet<string>, root: string): boolean => {
  for (const file of tracked) if (file.startsWith(`${root}/`)) return true;
  return false;
};

/**
 * Before izzy-ds spawns `file`, a native executable from the package at `pkgDir` (impeccable's engine), the trust
 * boundary the module hook applies to code: inside the repo `file`'s real path must be under a node_modules directory
 * (so a link to a committed workspace folder is refused), and no tracked entry may cover it, its package folder (as
 * git sees it, and its real path) or their ancestors, nor lie in that folder; outside the repo it may run. The same
 * per-run listing (trackedNodeModuleFiles). Throws PackageReadRefused for `file` with the reason, or the repo's
 * GitRefusedError.
 */
export function assertTrustedExecutable(file: string, pkgDir: string, repo: string): void {
  const realRepo = realOrNull(repo);
  const real = realOrNull(file);
  if (realRepo === null || real === null || !inside(realRepo, real)) return;
  const rel = (abs: string) => path.relative(realRepo, abs).split(path.sep).join('/');
  if (!rel(real).split('/').includes('node_modules')) {
    throw new PackageReadRefused(file, `resolves to ${rel(real)}, and inside the repo only installed code under node_modules runs`);
  }
  let tracked: ReadonlySet<string>;
  try {
    tracked = trackedNodeModuleFiles(realRepo);
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    throw new PackageReadRefused(file, `can't be checked against git: ${err.message}`);
  }
  const parent = realOrNull(path.dirname(pkgDir));
  const realPkg = realOrNull(pkgDir);
  const folders = [parent === null ? null : path.join(parent, path.basename(pkgDir)), realPkg].filter((d): d is string => d !== null && inside(realRepo, d));
  const committed = coveredByTracked(tracked, foldPath(rel(real))) ||
    folders.some((d) => coveredByTracked(tracked, foldPath(rel(d))) || trackedBelow(tracked, foldPath(rel(d))));
  if (committed) {
    throw new PackageReadRefused(file, "is committed to git under node_modules; izzy-ds doesn't run tools from the repository's own content — remove it from the index and reinstall");
  }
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
