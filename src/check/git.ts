// The changed-file sets behind `check --changed` and `check --base <ref>`, and the tracked-file tests the rendered cache
// and the web adapter's tools trust (spec §7.1, §7.2). git is the only program this module spawns, through execFile (no shell), always in `root`, and with arguments that never come from data a repo
// controls except the `base` ref, which is refused when it could be read as an option.
//
// Paths are root-relative: `git diff --relative` and `git ls-files` (by default) make every path relative to the
// current directory and leave out paths outside it, so they match the root-relative config globs when `root` is below
// the git top level. A failure is a GitError, never an empty change set (Review Focus 5); a path that can't be stored
// is skipped and reported, and the rest still count.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isRepoPath } from '../core/safe-fs.js';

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
 * The paths git tracks (committed or staged) under any `.izzy-ds/cache/` below `root`, in code-unit order, or null
 * when `root` isn't inside a git work tree. The rendered cache must never come from the repository (spec §7.1): a
 * committed entry could hold a forged pass. With `:(glob)` the leading `**` segment also matches no directory, so
 * the root's own cache counts (a plain pathspec needs a `/` before `.izzy-ds`), and `icase` catches
 * `.IZZY-DS/Cache/…`, which a case-insensitive file system checks out into the real cache directory.
 */
export async function trackedCacheFiles(root: string): Promise<string[] | null> {
  let listed: string;
  try {
    listed = await git(root, ['ls-files', '-z', '--', ':(glob,icase)**/.izzy-ds/cache/**']);
  } catch (err) {
    // ls-files fails outside a work tree (and in a .git directory); any other failure is a real one
    if (err instanceof GitError && !(await insideWorkTree(root))) return null;
    throw err;
  }
  return [...new Set(listed.split('\0').filter((p) => p !== ''))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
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
 * Every path git tracks under any `node_modules` directory below `root`, or as a `node_modules` entry itself (a gitlink
 * or a link named node_modules), with `glob,icase` pathspecs, so the root's own and `Node_Modules` count too; plus, with
 * `--recurse-submodules`, every such path committed inside a checked-out submodule (whose files the superproject lists
 * only as the gitlink). Relative to `root`, or null outside a git work tree: the web adapter's
 * trust-boundary hook builds its per-run set from it (spec §7.2). Synchronous, for the web adapter's tool resolution.
 * As for the cache, git failing in what is still a work tree (a `.git` at or above `root`) is a GitError, never
 * "nothing tracked"; git refusing the repo as of dubious ownership is a GitOwnershipError.
 */
export function trackedNodeModulesSync(root: string): string[] | null {
  const specs = [':(glob,icase)**/node_modules/**', ':(glob,icase)**/node_modules'];
  const own = lsFilesSync(root, [], specs); // gitlinks and links are listed as themselves
  if (own === null) return null;
  const inSubmodules = lsFilesSync(root, ['--recurse-submodules'], specs) ?? [];
  return [...new Set([...own, ...inSubmodules])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function lsFilesSync(root: string, options: readonly string[], pathspecs: readonly string[]): string[] | null {
  let listed: string;
  try {
    listed = gitSync(root, ['ls-files', '-z', ...options, '--', ...pathspecs]);
  } catch (err) {
    const dubious = err instanceof GitError ? DUBIOUS.exec(err.message) : null;
    if (dubious !== null) throw new GitOwnershipError((err as GitError).message, dubious[1]!);
    if (err instanceof GitError && !insideWorkTreeSync(root)) return null;
    throw err;
  }
  return [...new Set(listed.split('\0').filter((p) => p !== ''))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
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
