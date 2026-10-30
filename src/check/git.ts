// The changed-file sets behind `check --changed` and `check --base <ref>`, and the tracked-file tests the rendered cache
// and the web adapter's tools trust (spec §7.1, §7.2). git is the only program this module spawns, through execFile (no shell), always in `root`, and with arguments that never come from data a repo
// controls except the `base` ref, which is refused when it could be read as an option.
//
// Paths are root-relative: `git diff --relative` and `git ls-files` (by default) make every path relative to the
// current directory and leave out paths outside it, so they match the root-relative config globs when `root` is below
// the git top level. A failure is a GitError, never an empty change set (Review Focus 5); a path that can't be stored
// is skipped and reported, and the rest still count.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isRepoPath } from '../core/safe-fs.js';
import { fold } from './files.js';

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

/**
 * git refused the repository as of dubious ownership (it belongs to another user; git's safe.directory check). `repo`
 * is the directory git named. izzy-ds never overrides that check (no `-c safe.directory`): it protects shared machines.
 */
export class GitOwnershipError extends GitError {
  readonly repo: string;
  constructor(message: string, repo: string) {
    super(message);
    this.name = 'GitOwnershipError';
    this.repo = repo;
  }
}
const DUBIOUS = /detected dubious ownership in repository at '(.+)'/;

// A change set is a list of paths; this bounds the output of one git call, not the repo.
const MAX_BUFFER = 256 * 1024 * 1024;

function firstLine(text: string): string | undefined {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '');
}

// GIT_OPTIONAL_LOCKS=0: git diff may otherwise refresh and rewrite the index; check only reads.
const gitOptions = (root: string) =>
  ({ cwd: root, encoding: 'utf8', maxBuffer: MAX_BUFFER, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }) as const;

// The GitError for a failed run: `code` is the exit status (a number) or the spawn error's code.
function failure(args: readonly string[], code: unknown, signal: string | null | undefined, stderr: string, message: string): GitError {
  const subcommand = args[0]!;
  if (code === 'ENOENT') return new GitError('git is not installed or not on PATH');
  if (typeof code === 'number') {
    const line = firstLine(stderr);
    if (line !== undefined) return new GitError(line);
    // merge-base exits 1 without a word when the histories share no commit
    if (subcommand === 'merge-base') return new GitError(`no merge base between ${args[1]} and HEAD (shallow clone? fetch more history)`);
    return new GitError(`git ${subcommand} exited ${code}`);
  }
  if (signal) return new GitError(`git ${subcommand} was stopped by ${signal}`);
  // e.g. ERR_CHILD_PROCESS_STDIO_MAXBUFFER
  return new GitError(`git ${subcommand} failed: ${typeof code === 'string' ? code : firstLine(message) ?? 'unknown error'}`);
}

/** git's stdout, or a GitError: git's first stderr line, or a fixed message when git printed none. */
function git(root: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, gitOptions(root), (err, stdout, stderr) => {
      if (err === null) return resolve(stdout);
      reject(failure(args, err.code, err.signal, stderr, err.message));
    });
  });
}

/** `git` for a caller that can't wait (the web adapter's synchronous tool resolution): the same argv, options and errors. */
function gitSync(root: string, args: readonly string[]): string {
  try {
    // LC_ALL=C: insideWorkTreeSync reads git's own "not a git repository" line
    const options = gitOptions(root);
    return execFileSync('git', args, { ...options, env: { ...options.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { status?: number | null; signal?: string | null; stderr?: unknown };
    throw failure(args, typeof e.status === 'number' ? e.status : e.code, e.signal, typeof e.stderr === 'string' ? e.stderr : '', e.message);
  }
}

/**
 * Called with each path git listed that isn't repo-relative POSIX; the path is left out of the change set. Without
 * it, such a path throws GitError.
 */
export type OnSkip = (path: string) => void;

/**
 * The paths in git's NUL-separated outputs, unique and in code-unit order. An untracked nested repository is listed
 * as `<dir>/`; it counts as the change at `<dir>`. Every path is stored in the report's scope, so one that isn't
 * repo-relative POSIX (a backslash or a control character in a file name) is skipped and handed to `onSkip`, or, with
 * no `onSkip`, fails the call.
 */
function pathsOf(onSkip: OnSkip | undefined, ...outputs: string[]): string[] {
  const out = new Set<string>();
  for (const text of outputs) {
    for (const raw of text.split('\0')) {
      if (raw === '') continue;
      const p = raw.endsWith('/') ? raw.slice(0, -1) : raw;
      if (isRepoPath(p)) out.add(p);
      else if (onSkip) onSkip(raw);
      else throw new GitError(`git listed a path that isn't repo-relative POSIX: ${JSON.stringify(raw)}`);
    }
  }
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Tracked files that differ from HEAD (staged or not, deletions included) and untracked files that aren't ignored. */
export async function changedInWorkingTree(root: string, onSkip?: OnSkip): Promise<string[]> {
  // ls-files first: outside a repo it fails with git's own 'not a git repository' line, where diff would fall back
  // to --no-index mode and print a usage text.
  const untracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  // `--` keeps HEAD a revision even when a file named HEAD exists.
  const diff = await git(root, ['diff', '--name-only', '--no-renames', '--relative', '-z', 'HEAD', '--']);
  return pathsOf(onSkip, diff, untracked);
}

/**
 * The paths git tracks (committed or staged) at or under any `.izzy-ds/cache` below `root`, relative to `root` in the
 * index's spelling, in code-unit order; or null when `root` isn't inside a git work tree. The rendered cache must
 * never come from the repository (spec §7.1): a committed entry could hold a forged pass. git lists every path from
 * the work tree's top and the matching is done here, on folded segments (`fold`), as for node_modules
 * (trackedNodeModulesSync): a case-insensitive disk checks `.IZZY-DS/Cache/…`, `.izzy-d\u017f/cache/…` (U+017F, long
 * s; git's `:(icase)` folds ASCII only) and, in a root below the top, `SITE/.izzy-ds/cache/…` (git compares the
 * current folder's part of an index path exactly) out into the real cache directory.
 */
export async function trackedCacheFiles(root: string): Promise<string[] | null> {
  let shown: string;
  let listed: string;
  try {
    shown = await git(root, ['rev-parse', '--show-toplevel']);
    listed = await git(root, ['ls-files', '-z', '--full-name', '--', ':(top)']);
  } catch (err) {
    // git fails outside a work tree (and in a .git directory); any other failure is a real one
    if (err instanceof GitError && !(await insideWorkTree(root))) return null;
    throw err;
  }
  const prefix = belowTop(topOf(shown), root);
  const out = new Set<string>();
  for (const entry of listed.split('\0')) {
    if (entry === '') continue;
    const at = underRoot(entry, prefix);
    if (at !== null && at.folded.some((segment, i) => segment === '.izzy-ds' && at.folded[i + 1] === 'cache')) out.add(at.rel);
  }
  return sortedOf(out);
}

const sortedOf = (paths: Iterable<string>): string[] => [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const topOf = (shown: string): string => realOf(shown.replace(/\r?\n$/, ''));
// `root`'s real path below the work tree's `top`, as folded segments ([] for the top itself); a GitError when git's
// top doesn't hold it.
function belowTop(top: string, root: string): string[] {
  const below = path.relative(top, realOf(root));
  if (below === '..' || below.startsWith(`..${path.sep}`) || path.isAbsolute(below)) throw new GitError(`git's work tree ${top} doesn't hold ${root}`);
  return below === '' ? [] : fold(below.split(path.sep).join('/')).split('/');
}
// A top-relative index `entry` relative to root, when its leading segments fold to root's (`prefix`), with its folded
// root-relative segments; else null. Folding keeps every '/', so the folded segments line up with `entry`'s.
function underRoot(entry: string, prefix: readonly string[]): { rel: string; folded: string[] } | null {
  const folded = fold(entry).split('/');
  if (folded.length <= prefix.length || prefix.some((segment, i) => folded[i] !== segment)) return null;
  return { rel: entry.split('/').slice(prefix.length).join('/'), folded: folded.slice(prefix.length) };
}

// Asked only after ls-files failed, so a repo pays one git call. When git can't answer either, a `.git` entry in `root`
// or above it still counts as a work tree: git refusing a repo (dubious ownership, a broken index) must not read as
// "no repo here" and let a committed cache through.
async function insideWorkTree(root: string): Promise<boolean> {
  try {
    return (await git(root, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return hasDotGit(root);
  }
}
// As insideWorkTree, except that git's own answer that no repository is here (a bare `.git` folder that holds none)
// means none; any other failure where a `.git` exists (dubious ownership, a broken index) still counts as a work tree.
function insideWorkTreeSync(root: string): boolean {
  try {
    return gitSync(root, ['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch (err) {
    if (err instanceof GitError && /^fatal: not a git repository\b/.test(err.message)) return false;
    return hasDotGit(root);
  }
}
function hasDotGit(root: string): boolean {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/**
 * Whether the repo-relative POSIX path `rel` lies in a node_modules folder: one of its segments folds (`fold`: NFC,
 * then full case folding) to `node_modules`. A case-insensitive disk (APFS, NTFS) opens `NODE_MODULES/` and
 * `node_module\u017f/` (U+017F, long s) as that folder, and Node resolves into it, so each counts; git's `:(icase)`
 * folds ASCII only. The web adapter's trust boundary tests node_modules folders with it (spec §7.2), and
 * trackedNodeModulesSync lists with it.
 */
export function inNodeModulesFolder(rel: string): boolean {
  return fold(rel).split('/').includes('node_modules');
}

const realOf = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

/** The oldest git that lists submodule files with their modes (`ls-files --stage --recurse-submodules`). */
export const MIN_GIT_FOR_SUBMODULES = '2.36.0';

/**
 * Every path git tracks in a node_modules folder (`inNodeModulesFolder`) anywhere in the work tree that holds `root`:
 * files, links, and gitlinks such as a submodule at `node_modules/cosmiconfig` or at `node_modules` itself. `top` is
 * the work tree's real path and `paths` are relative to it, in the index's spelling, in code-unit order; null outside
 * a git work tree. The whole work tree, not only what lies below `root`: Node's resolution walks every folder above an
 * importer, so a committed `<top>/node_modules/x` is the same repository's content. The web adapter's trust boundary
 * (hook, package and executable checks) builds its per-run set from it (spec §7.2). Synchronous, for the web
 * adapter's tool resolution.
 *
 * git lists every path from the work tree's top (`rev-parse --show-toplevel`; `ls-files --full-name -- ':(top)'`), and
 * the filtering is done here, on folded segments: a pathspec would miss `node_module\u017f/…` (`:(icase)` folds ASCII
 * only) and, run in a folder below the top, `APP/node_modules/…` (git compares that folder's part of an index path
 * exactly), both of which a case-insensitive disk checks out into a real node_modules folder.
 *
 * Submodules: when the superproject has a gitlink, a second listing, with `--recurse-submodules`, adds the files
 * committed inside each checked-out submodule (`vendor/app/node_modules/…`, which the superproject lists only as the
 * gitlink), and the gitlink of each submodule git doesn't descend into, whatever its path. git descends only into an
 * active one, and a checkout stays on disk when it stops being active (a pull request can remove its .gitmodules
 * entry): the gitlink, which covers its folder, is all git can say of what that holds. So a repo without submodules
 * costs one listing, and one with them two. That listing needs git >= MIN_GIT_FOR_SUBMODULES; an older git that
 * refuses it gives a GitError that says so.
 *
 * As for the cache, git failing in what is still a work tree (a `.git` at or above `root`) is a GitError, never
 * "nothing tracked"; git refusing the repo as of dubious ownership is a GitOwnershipError.
 */
export function trackedNodeModulesSync(root: string): { top: string; paths: string[] } | null {
  const shown = trackedGitSync(root, ['rev-parse', '--show-toplevel']);
  if (shown === null) return null;
  const top = topOf(shown);
  belowTop(top, root);
  const out = new Set<string>();
  // Adds the entries of one `ls-files -z --stage` output (`<mode> <object> <stage>\t<path>` records); true when it
  // holds a gitlink. With `covering`, every gitlink counts, wherever it is.
  const add = (listed: string, covering: boolean): boolean => {
    let gitlinks = false;
    for (const record of listed.split('\0')) {
      if (record === '') continue;
      const tab = record.indexOf('\t');
      if (tab === -1) throw new GitError(`git ls-files printed a record without a path: ${JSON.stringify(record)}`);
      const gitlink = record.startsWith('160000 ');
      gitlinks ||= gitlink;
      const entry = record.slice(tab + 1);
      if ((gitlink && covering) || inNodeModulesFolder(entry)) out.add(entry);
    }
    return gitlinks;
  };
  const listing = ['ls-files', '-z', '--stage', '--full-name'];
  const own = trackedGitSync(root, [...listing, '--', ':(top)']);
  if (own === null) return null;
  if (add(own, false)) add(submoduleListing(root, listing) ?? '', true);
  return { top, paths: sortedOf(out) };
}

// The recursive listing; when git refuses it and is older than MIN_GIT_FOR_SUBMODULES, a GitError naming both
// versions instead of git's own refusal ("ls-files --recurse-submodules unsupported mode" before 2.36.0).
function submoduleListing(root: string, listing: readonly string[]): string | null {
  try {
    return trackedGitSync(root, [...listing, '--recurse-submodules', '--', ':(top)']);
  } catch (err) {
    if (err instanceof GitError && !(err instanceof GitOwnershipError)) {
      const found = gitVersionSync(root);
      if (found !== null && olderThan(found, MIN_GIT_FOR_SUBMODULES)) {
        throw new GitError(`izzy-ds needs git \u2265 ${MIN_GIT_FOR_SUBMODULES} to list submodule files (found ${found})`);
      }
    }
    throw err;
  }
}
function gitVersionSync(root: string): string | null {
  try {
    return /\d+\.\d+(?:\.\d+)?/.exec(gitSync(root, ['--version']))?.[0] ?? null;
  } catch {
    return null;
  }
}
function olderThan(found: string, min: string): boolean {
  const a = found.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

// gitSync for the tracked listing: null where git answers that `root` is in no work tree; git refusing the repo as of
// dubious ownership is a GitOwnershipError; any other failure where a `.git` exists at or above `root` is the GitError.
function trackedGitSync(root: string, args: readonly string[]): string | null {
  try {
    return gitSync(root, args);
  } catch (err) {
    const dubious = err instanceof GitError ? DUBIOUS.exec(err.message) : null;
    if (dubious !== null) throw new GitOwnershipError((err as GitError).message, dubious[1]!);
    if (err instanceof GitError && !insideWorkTreeSync(root)) return null;
    throw err;
  }
}

// impeccable's DESIGN.md names (impeccable-design.ts DESIGN_NAMES).
const DESIGN_MD_NAMES = new Set(['DESIGN.md', 'Design.md', 'design.md']);

/**
 * Every DESIGN.md git sees in the work tree below `root` (impeccable's three spellings): tracked, or untracked and not
 * ignored, outside any node_modules, relative to `root` and in code-unit order; null outside a git work tree. A
 * tracked file deleted from the work tree is still listed. The web adapter reports each one that isn't generated and
 * differs from the home's DESIGN.md (W1 Next.js run, M3).
 */
export async function workTreeDesignMdFiles(root: string): Promise<string[] | null> {
  let listed: string;
  try {
    listed = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(glob,icase)**/design.md']);
  } catch (err) {
    if (err instanceof GitError && !(await insideWorkTree(root))) return null;
    throw err;
  }
  const kept = listed
    .split('\0')
    .filter((p) => isRepoPath(p) && DESIGN_MD_NAMES.has(path.posix.basename(p)) && !p.split('/').some((s) => s.toLowerCase() === 'node_modules'));
  return [...new Set(kept)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Every path changed since the merge base of `base` and HEAD: the branch's commits plus the working tree. With
 * --no-renames, a rename lists both its sides.
 */
export async function changedSince(root: string, base: string, onSkip?: OnSkip): Promise<string[]> {
  if (base.startsWith('-')) throw new GitError(`invalid base ref ${base}: a ref can't start with '-'`);
  const sha = (await git(root, ['merge-base', base, 'HEAD'])).trim();
  const diff = await git(root, ['diff', '--name-only', '--no-renames', '--relative', '-z', sha, '--']);
  return pathsOf(onSkip, diff);
}
