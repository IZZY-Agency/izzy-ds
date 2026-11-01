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
import { fold } from '../../check/files.js';
import {
  committedPath, GitError, GitOwnershipError, inNodeModulesFolder, trackedKey, trackedNodeModulesSync, trackedPath, untrackCommand, type TrackedEntry, type TrackedListing,
} from '../../check/git.js';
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

/**
 * A tool package (or executable) with files committed to git under node_modules: planted through the repository, not
 * installed. `refusal` is `committedRefusal`'s sentence: the folder, repo-relative, why, and the way out; the message
 * puts the package in front of it.
 */
export class PackageCommitted extends PackageReadRefused {
  readonly package: string;
  readonly refusal: string;
  constructor(file: string, name: string, refusal: string) {
    super(file, refusal);
    this.name = 'PackageCommitted';
    this.package = name;
    this.refusal = refusal;
    this.message = `izzy-ds won't load ${name}: ${refusal}`;
  }
}

/**
 * Why code the tracked `entry` covers doesn't run, after `izzy-ds won't load <tool>: `: the folder, relative to the
 * repository's top (absolute in an enclosing work tree), is committed to git (or is a gitlink git can't list), why that
 * matters (`detail` adds to it), then the way out: untrack it (check/git.ts untrackCommand, from the repository's top
 * when it is a `git -C` into a work tree the repository holds), then delete the folder and reinstall, since `git rm
 * --cached` leaves the committed bytes on disk, untracked, where they count as installed (PR #15, Plan 3 round 5 row 5).
 * A gitlink outside node_modules delivers no bytes, and its folder holds what was put there, so it isn't deleted.
 */
export function committedRefusal(boundary: TrustBoundary, entry: TrackedEntry, detail = ''): string {
  const command = untrackCommand(boundary.top, entry);
  // a `git -C` into a work tree the repository holds runs from its top; one into an enclosing work tree, from anywhere
  const where = command.startsWith('git -C ') && entry.enclosing === undefined ? " (from the repository's top)" : '';
  const folder = committedPath(entry);
  const untrack = `untrack it with ${command}${where}`;
  const wayOut = entry.unlisted && !inNodeModulesFolder(entry.path) ? untrack : `${untrack}, then delete ${folder} and reinstall your dependencies`;
  if (entry.unlisted) {
    return `${entry.path} is a submodule or embedded repository git can't list (its folder holds no .git; code there could run while checks run${detail}); check it out, or ${wayOut}`;
  }
  return `${folder} is committed to git (code there could run while checks run${detail}); ${wayOut}`;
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
const inNodeModules = (dir: string) => inNodeModulesFolder(dir.split(path.sep).join('/'));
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

// Each repo git refused to read, and each repo's trust boundary: one listing per repo per run.
const refusedRepos = new Map<string, GitRefusedError>();
const boundaries = new Map<string, TrustBoundary>();

/** Forgets the git verdicts: a check run starts here (webToolVersions, the compat comparison that comes first). */
export function resetPackageChecks(): void {
  refusedRepos.clear();
  boundaries.clear();
}

/**
 * Where a repo's trust boundary lies, and what git tracks inside it (spec §7.2). `top` is the real path of the git work
 * tree that holds the repo, or of the repo itself outside git: the whole work tree, not only the izzy-ds root, since
 * Node's resolution walks every folder above an importer, so a committed `<top>/node_modules/x` above an izzy-ds root
 * is the same repository's content. `tracked` holds the paths git tracks in node_modules folders there
 * (`trackedNodeModulesSync`: any segment folding to node_modules, so `NODE_MODULES/…` and `node_module\u017f/…`
 * count), relative to `top` and folded (`fold`: the index may name a file in another case or normalisation than the
 * folder that holds it, and macOS and Windows check it out into that folder, so tracked paths and disk paths are
 * compared folded).
 */
export interface TrustBoundary {
  readonly top: string;
  readonly tracked: ReadonlyMap<string, TrackedEntry>; // keyed by trackedKey (the folded absolute path)
  // the load guard's (PR #15 third Codex review): the outermost work tree around `top` (`top` itself when none), and
  // every node_modules entry any work tree in it tracks, keyed as `tracked`
  readonly guardTop: string;
  readonly guardTracked: ReadonlyMap<string, TrackedEntry>;
}

/**
 * The trust boundary of the repo at `repo`: listed once per repo per run, for the package and executable checks here
 * and tool-guard.ts's O(1) checks. Nothing is tracked outside a git work tree (the documented limitation). git refusing
 * the repo (dubious ownership) throws the repo's one GitRefusedError, as a tool lookup does; any other git failure in
 * a work tree throws GitError.
 */
export function trustBoundary(repo: string): TrustBoundary {
  const realRepo = realOrNull(repo) ?? path.resolve(repo);
  const unreadable = refusedRepos.get(realRepo);
  if (unreadable !== undefined) throw unreadable;
  let boundary = boundaries.get(realRepo);
  if (boundary === undefined) {
    let listed: TrackedListing | null;
    try {
      listed = trackedNodeModulesSync(realRepo);
    } catch (err) {
      if (!(err instanceof GitOwnershipError)) throw err;
      const refused = new GitRefusedError(err.repo);
      refusedRepos.set(realRepo, refused);
      throw refused;
    }
    boundary =
      listed === null
        ? { top: realRepo, tracked: new Map(), guardTop: realRepo, guardTracked: new Map() }
        : {
            top: listed.top,
            tracked: new Map(listed.entries.map((e) => [trackedKey(trackedPath(listed!.top, e)), e])),
            guardTop: listed.guard.top,
            guardTracked: new Map(listed.guard.entries.map((e) => [trackedKey(trackedPath(listed!.top, e)), e])),
          };
    boundaries.set(realRepo, boundary);
  }
  return boundary;
}

const posixRel = (from: string, to: string) => path.relative(from, to).split(path.sep).join('/');
let kitCode: string | undefined;

/**
 * Whether the real path `real` is izzy-ds's own built code (its install's `dist/`), which runs wherever izzy-ds is
 * installed: it is the program already running, and what the tools load of it (the stylelint plugin, the compile
 * child) comes from there. Its dependencies are held to the boundary as any package is.
 */
export function isKitCode(real: string): boolean {
  kitCode ??= path.join((kitRoot ??= packageRoot()), 'dist'); // packageRoot is a real path
  return inside(kitCode, real);
}

/**
 * Why code at the real path `real` may not run under `boundary`, or null when it may. Inside the work tree, only
 * installed code runs: under a node_modules folder (`inNodeModulesFolder`; else 'not-installed') that no tracked entry
 * covers (else 'committed'). Code outside the work tree runs (a global install, an npx cache), and so does izzy-ds's
 * own (`isKitCode`).
 */
export function boundaryRefusal(boundary: TrustBoundary, real: string): 'not-installed' | 'committed' | null {
  // the outermost work tree around the root is the boundary (PR #15 third Codex review: a link a work tree around it
  // commits under node_modules led to a file it commits elsewhere), checked against every node_modules entry in it
  if (!inside(boundary.guardTop, real) || isKitCode(real)) return null;
  if (!inNodeModulesFolder(posixRel(boundary.guardTop, real))) return 'not-installed';
  return coveredByTracked(boundary.guardTracked, trackedKey(real)) ? 'committed' : null;
}

/** The tracked entry that covers the real path `real` under `boundary` (boundaryRefusal said 'committed'). */
export function coveringEntry(boundary: TrustBoundary, real: string): TrackedEntry | undefined {
  return coveredByTracked(boundary.guardTracked, trackedKey(real));
}

// The boundary for a check that refuses through PackageReadRefused: git failing in a work tree refuses `file`
// (fail closed); the repo's GitRefusedError propagates.
function boundaryFor(repo: string, file: string): TrustBoundary {
  try {
    return trustBoundary(repo);
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    throw new PackageUncheckable(file, err.message);
  }
}

/**
 * A package refused because git can't list the repo's tracked node_modules (git too old for the listing, the listing
 * failing): a refusal of every tool alike, not of this one, so the version lookup reports it once for the platform.
 */
export class PackageUncheckable extends PackageReadRefused {
  readonly gitMessage: string;
  constructor(file: string, gitMessage: string) {
    super(file, `can't be checked against git: ${gitMessage}`);
    this.name = 'PackageUncheckable';
    this.gitMessage = gitMessage;
  }
}

/**
 * Throws PackageCommitted when git tracks any file of the package at `pkgDir` in the repo's work tree
 * (`trustBoundary`). Checked at the package directory as git sees it (its parent's real path, itself unresolved, so a
 * tracked link counts) and, when it is a link, at its target when that lies under a node_modules in the work tree (a
 * package manager store such as pnpm's .pnpm). A directory outside the work tree (izzy-ds's own install elsewhere)
 * isn't repository content and isn't asked about. Outside a git work tree there is nothing to check: a documented
 * limitation. git failing in a work tree refuses the package (fail closed); git refusing the repo itself (dubious
 * ownership) refuses every tool of that repo with one GitRefusedError.
 */
function assertNotCommitted(pkgDir: string, manifest: string, name: string, repo: string): void {
  if (realOrNull(repo) === null) return;
  const boundary = boundaryFor(repo, manifest);
  const { top, tracked } = boundary;
  const parent = realOrNull(path.dirname(pkgDir));
  const real = realOrNull(pkgDir);
  const roots = new Set<string>();
  if (parent !== null && inside(top, path.join(parent, path.basename(pkgDir)))) roots.add(trackedKey(path.join(parent, path.basename(pkgDir))));
  if (real !== null && inside(top, real) && inNodeModulesFolder(posixRel(top, real))) roots.add(trackedKey(real));
  for (const root of roots) {
    const entry = coveredByTracked(tracked, root) ?? trackedBelow(tracked, root);
    if (entry !== undefined) throw new PackageCommitted(manifest, name, committedRefusal(boundary, entry));
  }
}

/**
 * Whether a tracked entry covers the path whose trackedKey is `key`: the path itself or any of its ancestors is tracked. A
 * gitlink (a submodule), a tracked link or a tracked file is one entry, and everything beneath it is its content, so a
 * prefix counts as much as the path. One lookup per path segment.
 */
export function coveredByTracked(tracked: ReadonlyMap<string, TrackedEntry>, key: string): TrackedEntry | undefined {
  for (let at = key.indexOf('/'); at !== -1; at = key.indexOf('/', at + 1)) {
    const entry = tracked.get(key.slice(0, at));
    if (entry !== undefined) return entry;
  }
  return tracked.get(key);
}
// A tracked entry beneath the folder whose trackedKey is `root` (a package folder holding a committed file), if any.
const trackedBelow = (tracked: ReadonlyMap<string, TrackedEntry>, root: string): TrackedEntry | undefined => {
  for (const [file, entry] of tracked) if (file.startsWith(`${root}/`)) return entry;
  return undefined;
};

/**
 * Before izzy-ds spawns `file`, a native executable from the package at `pkgDir` (impeccable's engine), the trust
 * boundary the module hook applies to code (`boundaryRefusal`, the repo's whole work tree): inside the work tree
 * `file`'s real path must be under a node_modules directory (so a link to a committed workspace folder is refused), and
 * no tracked entry may cover it, its package folder (as git sees it, and its real path) or their ancestors, nor lie in
 * that folder; outside the work tree it may run. The same per-run listing (trustBoundary). Throws PackageReadRefused
 * for `file` with the reason, or the repo's GitRefusedError.
 */
export function assertTrustedExecutable(file: string, pkgDir: string, repo: string): void {
  const real = realOrNull(file);
  if (realOrNull(repo) === null || real === null) return;
  const boundary = boundaryFor(repo, file);
  const { top, tracked } = boundary;
  const refusal = boundaryRefusal(boundary, real);
  if (refusal === null && (!inside(top, real) || isKitCode(real))) return;
  if (refusal === 'not-installed') {
    throw new PackageReadRefused(file, `resolves to ${posixRel(top, real)}, and inside the repo only installed code under node_modules runs`);
  }
  const parent = realOrNull(path.dirname(pkgDir));
  const realPkg = realOrNull(pkgDir);
  const folders = [parent === null ? null : path.join(parent, path.basename(pkgDir)), realPkg].filter((d): d is string => d !== null && inside(top, d));
  let entry = refusal === 'committed' ? coveringEntry(boundary, real) : undefined;
  for (const d of folders) entry ??= coveredByTracked(tracked, trackedKey(d)) ?? trackedBelow(tracked, trackedKey(d));
  if (entry !== undefined) throw new PackageCommitted(file, path.basename(pkgDir), committedRefusal(boundary, entry));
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
