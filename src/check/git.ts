// The changed-file sets behind `check --changed` and `check --base <ref>`, and the tracked-file test the rendered cache
// trusts (spec §7.1). git is the only program this module spawns, through execFile (no shell), always in `root`, and with arguments that never come from data a repo
// controls except the `base` ref, which is refused when it could be read as an option.
//
// Paths are root-relative: `git diff --relative` and `git ls-files` (by default) make every path relative to the
// current directory and leave out paths outside it, so they match the root-relative config globs when `root` is below
// the git top level. A failure is a GitError, never an empty change set (Review Focus 5); a path that can't be stored
// is skipped and reported, and the rest still count.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isRepoPath } from '../core/safe-fs.js';

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

// A change set is a list of paths; this bounds the output of one git call, not the repo.
const MAX_BUFFER = 256 * 1024 * 1024;

function firstLine(text: string): string | undefined {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '');
}

/** git's stdout, or a GitError: git's first stderr line, or a fixed message when git printed none. */
function git(root: string, args: readonly string[]): Promise<string> {
  const subcommand = args[0]!;
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      // GIT_OPTIONAL_LOCKS=0: git diff may otherwise refresh and rewrite the index; check only reads.
      { cwd: root, encoding: 'utf8', maxBuffer: MAX_BUFFER, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (err, stdout, stderr) => {
        if (err === null) return resolve(stdout);
        const code: unknown = err.code;
        if (code === 'ENOENT') return reject(new GitError('git is not installed or not on PATH'));
        if (typeof code === 'number') {
          const line = firstLine(stderr);
          if (line !== undefined) return reject(new GitError(line));
          // merge-base exits 1 without a word when the histories share no commit
          if (subcommand === 'merge-base') {
            return reject(new GitError(`no merge base between ${args[1]} and HEAD (shallow clone? fetch more history)`));
          }
          return reject(new GitError(`git ${subcommand} exited ${code}`));
        }
        if (err.signal) return reject(new GitError(`git ${subcommand} was stopped by ${err.signal}`));
        // e.g. ERR_CHILD_PROCESS_STDIO_MAXBUFFER
        reject(new GitError(`git ${subcommand} failed: ${typeof code === 'string' ? code : firstLine(err.message) ?? 'unknown error'}`));
      },
    );
  });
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
    for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, '.git'))) return true;
      if (path.dirname(dir) === dir) return false;
    }
  }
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
