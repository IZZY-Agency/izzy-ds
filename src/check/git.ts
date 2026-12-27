// The changed-file sets behind `check --changed` and `check --base <ref>`, and the tracked-file tests the rendered cache
// and the web adapter's tools trust (spec §7.1, §7.2). git is the only program this module spawns, through execFile
// (no shell), in `root` or, for the tracked-node_modules listing, in the work trees git names around and inside it
// (its superprojects, the repositories its gitlinks hold), and with arguments that never come from data a repo
// controls except the `base` ref, which is refused when it could be read as an option. The git it spawns is an absolute
// path, found on PATH outside the repository and every node_modules folder (findGit), never a bare `git`.
//
// The change sets' paths are root-relative: `git diff --relative` and `git ls-files` (by default) make every path
// relative to the current directory and leave out paths outside it, so they match the root-relative config globs when
// `root` is below the git top level; the tracked listings say what theirs are relative to. A failure is a GitError, never an empty change set (Review Focus 5); a path that can't be stored
// is skipped and reported, and the rest still count.
import { execFile, execFileSync } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { isRepoPath } from '../core/safe-fs.js';
import { printedUnless, printedWord } from '../lifecycle/shell.js';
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

// Every git the kit runs is hardened (PR #14 Codex round 3, P1), in this one runner: `protocol.allow=never` refuses
// every transport, so nothing a repository configures can run a command (a promisor remote's lazy fetch of a missing
// object, its core.sshCommand, a credential helper); `core.fsmonitor=false` runs no fsmonitor hook. An empty
// GIT_ALLOW_PROTOCOL allows no protocol and overrides every `protocol.<name>.allow`, which would otherwise beat
// `protocol.allow=never` (round 4, row 2). GIT_NO_LAZY_FETCH stops lazy fetching outright (git 2.44+; the empty
// GIT_ALLOW_PROTOCOL covers older gits down to the 2.36 minimum), and GIT_TERMINAL_PROMPT=0 never asks.
// GIT_OPTIONAL_LOCKS=0: git diff may otherwise refresh and rewrite the index; check only reads. git's configuration
// (system, global, the repository's own .git/config) is trusted like the installed node_modules (design §7.2): a pull
// request can't change it, so a clean filter it defines runs here as in the developer's own `git diff`; repository
// content, .gitattributes and .gitmodules included, is not.
const HARDENED = ['-c', 'protocol.allow=never', '-c', 'core.fsmonitor=false'] as const;

// ---- which git (PR #15, Plan 3 P1) ----

const NO_GIT =
  'git is not installed or not on PATH outside node_modules folders: izzy-ds never runs a git from one (npm and npx put node_modules/.bin first on PATH), nor from an empty or relative PATH entry; install git, or put its folder on PATH';

/** What findGit reads: PATH's value and the platform's rules. */
export interface GitLookup {
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
}

/**
 * The git the kit runs, and the PATH its own children get (PR #15; the boundary from its third Codex review). npm and npx
 * put `<folder>/node_modules/.bin` first on PATH for the folder they run in and each one above it, so a bare `git` ran
 * a `node_modules/.bin/git` committed to the repository before any trust check (Plan 3 confirmed a planted git runs).
 * The rest of the environment is the user's own and trusted, like git's configuration: the PATH entries they set
 * (direnv's included, which `direnv allow` trusts), GIT_DIR, GIT_WORK_TREE, GIT_EXEC_PATH and the other GIT_*
 * variables, which their own git honours too. So only what package managers inject is removed: each PATH entry with a
 * `node_modules` segment (compared folded, on the entry as written and on its real path), and each empty or relative
 * one, which resolves against the working folder. The first regular, executable `git` in the rest (on Windows only
 * `git.exe`) whose real path has no node_modules segment either is the one; the rest of PATH is what git's own children
 * see. None: a GitError, never a bare `git`.
 */
export function findGit({ pathEnv, platform }: GitLookup): { bin: string; trusted: string[] } {
  const windows = platform === 'win32';
  const name = windows ? 'git.exe' : 'git';
  const delimiter = windows ? ';' : ':';
  const sep = windows ? '\\' : '/';
  const injected = (p: string) => inNodeModulesFolder(p.split(sep).join('/'));
  const trusted: string[] = [];
  let bin: string | null = null;
  for (const entry of (pathEnv ?? '').split(delimiter)) {
    if (entry === '' || !path.isAbsolute(entry) || injected(entry)) continue;
    let dir: string;
    try {
      dir = realpathSync.native(entry);
    } catch {
      continue;
    }
    if (injected(dir)) continue;
    trusted.push(entry);
    if (bin !== null) continue;
    const file = path.join(dir, name);
    try {
      const real = realpathSync.native(file);
      if (injected(real) || !statSync(real).isFile()) continue;
      if (!windows) accessSync(real, fsConstants.X_OK);
    } catch {
      continue;
    }
    bin = file;
  }
  if (bin === null) throw new GitError(NO_GIT);
  return { bin, trusted };
}

// PATH's name in `env`: `Path` and the like on Windows, whose environment ignores case
function pathKey(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return 'PATH';
  return Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'Path';
}

const found = new Map<string, { bin: string; trusted: string[] }>();
/** The git for this process (findGit over its PATH), resolved once for each PATH it has. */
export function gitExecutable(): { bin: string; trusted: string[] } {
  const pathEnv = process.env[pathKey(process.env, process.platform)];
  let hit = found.get(pathEnv ?? '');
  if (hit === undefined) {
    hit = findGit({ pathEnv, platform: process.platform });
    found.set(pathEnv ?? '', hit);
  }
  return hit;
}

// The GIT_* variables that select a repository, removed for the probes of the folders around a work tree, which plain
// discovery must find whatever repository the user's own environment selects for the root (PR #15 third Codex review).
const REPOSITORY_SELECTING = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
]);
/**
 * `env` without the repository-selecting GIT_* variables, each name compared upper-cased (PR #15 fourth Codex review:
 * Windows reads `Git_Dir` as GIT_DIR); harmless on POSIX, where git reads only the exact names.
 */
export function discoveryEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !REPOSITORY_SELECTING.has(key.toUpperCase())));
}
/** How a git call treats the environment: the user's (`own`, the default) or with the repository-selecting GIT_* removed. */
type GitEnv = 'own' | 'discover';

const gitOptions = (root: string, trusted: readonly string[], mode: GitEnv = 'own') => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // git's own children (a filter, a helper) see only the PATH entries findGit trusts, and never the working folder
    [pathKey(process.env, process.platform)]: trusted.join(process.platform === 'win32' ? ';' : ':'),
    ...(process.platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1' } : {}),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: '',
  };
  return { cwd: root, encoding: 'utf8', maxBuffer: MAX_BUFFER, windowsHide: true, env: mode === 'discover' ? discoveryEnv(env) : env } as const;
};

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
    let found: { bin: string; trusted: string[] };
    try {
      found = gitExecutable();
    } catch (err) {
      reject(err);
      return;
    }
    execFile(found.bin, [...HARDENED, ...args], gitOptions(root, found.trusted), (err, stdout, stderr) => {
      if (err === null) return resolve(stdout);
      reject(failure(args, err.code, err.signal, stderr, err.message));
    });
  });
}

/** What remoteGit returns: git's exit status, its stdout as bytes and its stderr as text. */
export interface GitRun {
  code: number;
  stdout: Uint8Array;
  stderr: string;
}

// The one output bound of a remote git call: a home's file is at most 16 MiB (Plan 3 Task 9), and ls-tree lists one tree.
const REMOTE_MAX_BUFFER = 64 * 1024 * 1024;
// A fetch from a remote that stops answering ends here rather than hanging the command.
const REMOTE_TIMEOUT_MS = 10 * 60 * 1000;

// The subcommand of a git argv: the first argument that isn't an option or the value of `-c` or `-C`.
function subcommandOf(args: readonly string[]): string {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c' || args[i] === '-C') i++;
    else if (!args[i]!.startsWith('-')) return args[i]!;
  }
  return 'git';
}

/** The one transport a remote git call may use: `file` for a local home, `https` for a URL (Task 9 fix round 1). */
export type RemoteProtocol = 'file' | 'https';

// What remoteGitEnv sets, whatever the environment has (each name compared upper-cased: Windows ignores case).
const REMOTE_SET = ['GIT_NO_LAZY_FETCH', 'GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'GIT_ALLOW_PROTOCOL', 'GIT_LITERAL_PATHSPECS'];
// The other pathspec variables: git refuses a call that has one of them beside GIT_LITERAL_PATHSPECS (review of #268).
const OTHER_PATHSPECS = ['GIT_ICASE_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS'];

/**
 * The environment of a remote git call: `base` without the repository-selecting GIT_* variables (discoveryEnv), with
 * GIT_NO_LAZY_FETCH=1, GIT_ALLOW_PROTOCOL set to `protocol` alone (empty, so no transport at all, for a call that reaches
 * no remote), and no prompt for credentials: GIT_TERMINAL_PROMPT=0 for git's own, GCM_INTERACTIVE=never for Git
 * Credential Manager (Git for Windows' default helper), which would otherwise open a window or a browser and wait.
 * GIT_ASKPASS and SSH_ASKPASS stay as the environment has them: they are the developer's or CI's own, like git's
 * configuration (design §7.2), and may supply a token without asking (Task 9 fix round 1 ruling); a credential helper that
 * answers without prompting, and an http.extraHeader token, keep working too. A path given to git is that path, never a
 * pattern: GIT_LITERAL_PATHSPECS=1, and none of the variables that would read it otherwise. GIT_CONFIG goes too: `git
 * config` alone reads the file it names, in place of the settings every other command goes by (#272).
 */
export function remoteGitEnv(base: NodeJS.ProcessEnv, protocol: RemoteProtocol | undefined): NodeJS.ProcessEnv {
  const kept = Object.entries(discoveryEnv(base)).filter(([key]) => !REMOTE_SET.includes(key.toUpperCase()) && !OTHER_PATHSPECS.includes(key.toUpperCase()) && key.toUpperCase() !== 'GIT_CONFIG');
  return { ...Object.fromEntries(kept), GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: protocol ?? '', GIT_LITERAL_PATHSPECS: '1' };
}

/** How remoteGit runs one call: in `cwd`, allowed `protocol` alone (none when absent), with `input` on its stdin. */
export interface RemoteGitOptions {
  cwd: string;
  protocol?: RemoteProtocol;
  input?: Uint8Array;
}

/**
 * The one git that reaches a remote: `izzy-ds sync` fetching a home's tag into a scratch bare repository it made, and
 * listing a home's tags (Plan 3 Task 9). The same git, HARDENED flags and environment as every other call, with the
 * environment remoteGitEnv makes: GIT_ALLOW_PROTOCOL allows `opts.protocol` alone (the caller also passes `-c
 * protocol.<it>.allow=always`; the empty value every other call gets would refuse it), no credential prompt, and the
 * repository-selecting GIT_* variables removed, so the scratch repository the caller names with --git-dir is the one git
 * writes to whatever the environment selects. `opts.input` goes to git's stdin, which is closed either way. stdout stays
 * bytes (a blob is read as it is); a non-zero exit is returned, not thrown. A GitError when git can't be run, its output
 * passes REMOTE_MAX_BUFFER, or it runs past REMOTE_TIMEOUT_MS.
 */
export function remoteGit(args: readonly string[], opts: RemoteGitOptions): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    let found: { bin: string; trusted: string[] };
    try {
      found = gitExecutable();
    } catch (err) {
      reject(err);
      return;
    }
    const base = gitOptions(opts.cwd, found.trusted, 'discover');
    const child = execFile(
      found.bin,
      [...HARDENED, ...args],
      { cwd: opts.cwd, env: remoteGitEnv(base.env, opts.protocol), encoding: 'buffer', maxBuffer: REMOTE_MAX_BUFFER, timeout: REMOTE_TIMEOUT_MS, windowsHide: true },
      (err, stdout, stderr) => {
        const errText = Buffer.from(stderr).toString('utf8');
        if (err === null) return resolve({ code: 0, stdout: new Uint8Array(stdout), stderr: errText });
        if (typeof err.code === 'number' && !err.killed) return resolve({ code: err.code, stdout: new Uint8Array(stdout), stderr: errText });
        reject(failure([subcommandOf(args)], err.code, err.signal, errText, err.message));
      },
    );
    // a git that exits before reading all of its input (a refusal) closes the pipe: that is its exit status's to report
    child.stdin?.on('error', () => {});
    child.stdin?.end(opts.input === undefined ? undefined : Buffer.from(opts.input.buffer, opts.input.byteOffset, opts.input.byteLength));
  });
}

/** `git` for a caller that can't wait (the web adapter's synchronous tool resolution): the same argv, options and errors. */
function gitSync(root: string, args: readonly string[], mode: GitEnv = 'own'): string {
  try {
    // LC_ALL=C: insideWorkTreeSync reads git's own "not a git repository" line
    const found = gitExecutable();
    const options = gitOptions(root, found.trusted, mode);
    return execFileSync(found.bin, [...HARDENED, ...args], { ...options, env: { ...options.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (err instanceof GitError) throw err;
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

/**
 * The paths the work tree that holds `dir` tracks at or under it, relative to `dir`, in code-unit order; or null when
 * `dir` isn't inside a git work tree. Asked from `dir` itself, so a repository of its own (a submodule's index) is seen
 * where the outer repository lists only its gitlink.
 */
export async function trackedUnder(dir: string): Promise<string[] | null> {
  try {
    const listed = await git(dir, ['ls-files', '-z', '--', '.']);
    return pathsOf(undefined, listed);
  } catch (err) {
    if (err instanceof GitError && !(await insideWorkTree(dir))) return null;
    throw err;
  }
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

/**
 * The bytes of the root-relative POSIX `rel` as committed at HEAD (`git cat-file blob HEAD:./<rel>`, read-only, through
 * the hardened runner: an object missing from a partial clone is never fetched), or null when there are none to compare
 * with: outside a git work tree, before the first commit, when HEAD doesn't hold the path, when its object is missing,
 * or when git can't say (fail closed). The DESIGN.md mirror's ownership compares with them (tokens/design-md/mirror.ts).
 */
export async function committedBytes(root: string, rel: string): Promise<Buffer | null> {
  if (!isRepoPath(rel)) return null;
  let found: { bin: string; trusted: string[] };
  try {
    found = gitExecutable();
  } catch {
    return null; // no git izzy-ds runs: nothing to compare with
  }
  return new Promise((resolve) => {
    execFile(found.bin, [...HARDENED, 'cat-file', 'blob', `HEAD:./${rel}`], { ...gitOptions(root, found.trusted), encoding: 'buffer' }, (err, stdout) =>
      resolve(err === null ? stdout : null),
    );
  });
}

/** The rule that makes git ignore a path: the ignore file as git names it, the rule's line in it, and its pattern. */
export interface IgnoreRule {
  source: string;
  line: number;
  pattern: string;
}

/**
 * Which of the root-relative paths `rels` git ignores, each with the rule that does: the .gitignore files,
 * .git/info/exclude and core.excludesFile, as `git add` reads them. A path git tracks is never ignored, and one a
 * negated rule (`!…`) matches last is kept. An empty map when git ignores none of them, or `rels` is empty (no git
 * call); null outside a git work tree (nothing is ignored there); a GitError when git can't say inside one (no git
 * izzy-ds runs, a broken index, dubious ownership), never a silent "none".
 *
 * Review 1 H02. The answer for a path is about that literal path. `check-ignore` reads its inputs as pathspecs when it
 * looks in the index (a tracked `i18n/a/x.json` hid an untracked, ignored `i18n/[app]/x.json`), and refuses
 * `--literal-pathspecs`. So the tracked paths are taken out by exact name from one `ls-files -z` (root-relative, the
 * index under root), and the rest asked with `check-ignore --no-index -v -z --stdin`, each prefixed `./` so a leading
 * ':' is never pathspec magic; git echoes each path as given, so the prefix is dropped from its answer. Both through
 * the hardened runner, the paths on stdin, so no path is ever read as an option.
 */
export async function ignoredBy(root: string, rels: readonly string[]): Promise<Map<string, IgnoreRule> | null> {
  const out = new Map<string, IgnoreRule>();
  if (rels.length === 0) return out;
  let found: { bin: string; trusted: string[] };
  try {
    found = gitExecutable();
  } catch (err) {
    // review 1 H04: inside a repository, git izzy-ds can't run is the caller's error to report, never "none ignored"
    if (hasDotGit(root)) throw err;
    return null; // no repository here, and no git to ask: nothing is ignored
  }
  const args = ['check-ignore', '--no-index', '-v', '-z', '--stdin'];
  let stdout: string;
  try {
    const tracked = new Set((await git(root, ['ls-files', '-z', '--cached'])).split('\0'));
    const asked = rels.filter((r) => !tracked.has(r));
    if (asked.length === 0) return out;
    stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(found.bin, [...HARDENED, ...args], gitOptions(root, found.trusted), (err, text, stderr) => {
        if (err === null) return resolve(text);
        if (err.code === 1 && !err.killed) return resolve(''); // exit 1: none of the paths is ignored
        reject(failure(args, err.code, err.signal, stderr, err.message));
      });
      child.stdin?.on('error', () => {}); // a git that exits before reading its input: its exit status reports it
      child.stdin?.end(asked.map((r) => `./${r}\0`).join(''));
    });
  } catch (err) {
    if (err instanceof GitError && !(await insideWorkTree(root))) return null;
    throw err;
  }
  // -z -v: <source> NUL <line> NUL <pattern> NUL ./<path> NUL for each path a rule matched
  const fields = stdout.split('\0');
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [source, line, pattern, asked] = [fields[i]!, fields[i + 1]!, fields[i + 2]!, fields[i + 3]!];
    if (pattern.startsWith('!')) continue; // a negated rule matched last: git keeps the path
    out.set(asked.startsWith('./') ? asked.slice(2) : asked, { source, line: Number(line), pattern });
  }
  return out;
}

/**
 * The commit HEAD names, 40 hex (SHA-1) or 64 hex (SHA-256) (`git rev-parse HEAD`, through the hardened runner), or null when there is none to name:
 * outside a git work tree, before the first commit, or when git can't say (the home artifact's `sourceCommit` is then
 * null).
 */
export async function headCommit(root: string): Promise<string | null> {
  try {
    const out = (await git(root, ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'])).trim();
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(out) ? out : null; // SHA-1, or SHA-256 in a repository made with --object-format=sha256
  } catch (err) {
    if (err instanceof GitError) return null;
    throw err;
  }
}

/** Where a folder stands for a caller about what `git add` and `git commit` would store of it (workTreeState). */
export type WorkTreeState = { kind: 'work-tree' } | { kind: 'none' } | { kind: 'unusable'; why: string; fix: string };
/**
 * Whether `root` is in a git work tree, by git's exit status and its fixed answer, never by its words (review of #268):
 * `none` only when git finds no repository and no `.git` entry stands in `root` or above it; a repository git can't use
 * (a linked worktree whose data is gone, dubious ownership, an empty `.git` folder), or one with no work tree here (a
 * bare one, the inside of a `.git` folder), is `unusable`, with why. GitError when git can't be run or its answer can't
 * be read.
 */
export async function workTreeState(root: string): Promise<WorkTreeState> {
  const variable = await selectsAnother(root);
  if (variable !== null) return { kind: 'unusable', why: `${variable} in the environment selects another one than the home's folder is in`, fix: `unset ${variable}` };
  const run = await remoteGit(['rev-parse', '--is-inside-work-tree'], { cwd: root });
  if (run.code !== 0) return dotGitEntry(realOf(root)) ? { kind: 'unusable', why: firstLine(run.stderr) ?? `git rev-parse ended with ${run.code}`, fix: 'repair it' } : { kind: 'none' };
  const answer = Buffer.from(run.stdout).toString('utf8');
  if (answer === 'true\n') return { kind: 'work-tree' };
  if (answer === 'false\n') return { kind: 'unusable', why: 'git says it has no work tree here: it is bare, or the home is inside a .git folder', fix: 'repair it' };
  throw new GitError(`git rev-parse gave an answer izzy-ds can't read (${JSON.stringify(answer.slice(0, 200))})`);
}

// The variable, GIT_DIR or GIT_WORK_TREE, that selects another repository or work tree than the one `root` is in, or null
// (review 2 of #268). headCommit reads the repository they select and remoteGit the one the folder is in, so a caller that
// needs both goes on only when they are one. Set alone is no reason to refuse: git exports GIT_DIR to the hooks of a
// linked worktree. A relative value is relative to the folder the process was started in, as for the developer's own git.
async function selectsAnother(root: string): Promise<'GIT_DIR' | 'GIT_WORK_TREE' | null> {
  const { GIT_DIR: dir, GIT_WORK_TREE: tree } = process.env;
  if (dir === undefined && tree === undefined) return null;
  const lines = (run: GitRun) => (run.code === 0 ? Buffer.from(run.stdout).toString('utf8').split('\n') : []);
  const [ownDir, ownTree] = lines(await remoteGit(['rev-parse', '--absolute-git-dir', '--show-toplevel'], { cwd: root }));
  const same = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && realOf(a) === realOf(b);
  // --resolve-git-dir: the repository a folder is, or a `.git` file names
  if (dir !== undefined && !same(lines(await remoteGit(['rev-parse', '--resolve-git-dir', dir], { cwd: process.cwd() }))[0], ownDir)) return 'GIT_DIR';
  return tree !== undefined && !same(tree, ownTree) ? 'GIT_WORK_TREE' : null;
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
function insideWorkTreeSync(root: string, mode: GitEnv = 'own'): boolean {
  try {
    return gitSync(root, ['rev-parse', '--is-inside-work-tree'], mode).trim() === 'true';
  } catch (err) {
    if (err instanceof GitError && /^fatal: not a git repository\b/.test(err.message)) return false;
    return hasDotGit(root);
  }
}
// Whether something named `.git` stands in `root` or above it, looked at and never followed: a link whose target is gone,
// or an entry that can't be looked at, is there all the same (review 2 of #268).
function dotGitEntry(root: string): boolean {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    try {
      lstatSync(path.join(dir, '.git'));
      return true;
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return true;
    }
    if (path.dirname(dir) === dir) return false;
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
 * One path the tracked-node_modules listing holds: `path`, relative to the outermost work tree's top in the index's
 * spelling, is tracked in a node_modules folder (by that work tree or one nested in it), or, with `unlisted`, is a
 * gitlink whose folder git can't list (it holds no repository of its own), which covers everything beneath it. One an
 * enclosing work tree tracks (a work tree around the outermost one that no gitlink names) has `enclosing`: that work
 * tree's real top and the path relative to it; its `path` leads there from the outermost top (`../node_modules/x`).
 */
export interface TrackedEntry {
  path: string;
  unlisted: boolean;
  enclosing?: { top: string; path: string };
}

// How deep the listing follows gitlinks into nested repositories; one nested deeper counts as unlisted (fail closed).
const MAX_NESTING = 16;

/**
 * The tracked-node_modules listing: every path git tracks in a node_modules folder (`inNodeModulesFolder`) anywhere in
 * the outermost git work tree that holds `root`, the one helper both the web adapter's trust boundary (hook, package
 * and executable checks; spec §7.2) and Plan 3's run-step refusal build on. `top` is that work tree's real path and
 * every entry's path is relative to it; null outside a git work tree. Synchronous, for the web adapter's tool
 * resolution.
 *
 * - **The outermost work tree.** Node's resolution walks every folder above an importer, so the whole repository
 *   counts, not only the izzy-ds root: from `git rev-parse --show-toplevel`, up through
 *   `git rev-parse --show-superproject-working-tree` until it prints nothing, so a root that is itself a submodule
 *   counts what its superproject commits above it.
 * - **Folded segments.** git lists every path of a work tree from its top (`ls-files -z --stage --full-name --
 *   ':(top)'`) and the matching is done here: a pathspec would miss `node_module\u017f/…` (`:(icase)` folds ASCII
 *   only) and, run in a folder below the top, `APP/node_modules/…` (git compares that folder's part of an index path
 *   exactly), both of which a case-insensitive disk checks out into a real node_modules folder.
 * - **Gitlinks.** When a work tree holds a gitlink, a second listing with `--recurse-submodules` adds what its
 *   checked-out, active submodules commit (git >= MIN_GIT_FOR_SUBMODULES; an older git that refuses it gives a GitError
 *   that says so). A gitlink git doesn't recurse into (a submodule whose .gitmodules entry is gone, which a pull request
 *   can do while its checkout stays on disk; an embedded repository, `git add <folder>`, with no .gitmodules entry at
 *   all) is listed the same way through the repository its folder holds, under its folder, so an install in such a
 *   folder still loads while what it commits doesn't. One whose folder holds no repository of its own can't be listed:
 *   it is an `unlisted` entry, covering its whole folder.
 * - **Enclosing work trees** (PR #15, Plan 3 round 5 row 1). A work tree around the outermost one that no gitlink names
 *   (a main checkout around a linked worktree at `.worktrees/feat`; an outer repository around an untracked one) is
 *   found by walking up from the folder above the top to each folder holding `.git`, asking git there, until none is
 *   left; the outermost is included. In each, only the entries under `<a>/node_modules` count, for each folder `a` at
 *   or above the root inside it: Node's resolution and npm's PATH reach exactly those. Its way out is a `git -C <its
 *   top>` (untrackCommand).
 * - Out of scope: an untracked nested repository (no gitlink names it) can't be delivered by a commit.
 *
 * As for the cache, git failing in what is still a work tree (a `.git` at or above `root`) is a GitError, never
 * "nothing tracked"; git refusing the repo as of dubious ownership is a GitOwnershipError.
 */
export function trackedNodeModulesSync(root: string): TrackedListing | null {
  // each work tree's top and, on the next line when it is a submodule, its superproject's: one git call per level
  const levels = ['rev-parse', '--show-toplevel', '--show-superproject-working-tree'];
  const first = trackedGitSync(root, levels);
  if (first === null) return null;
  let shown: string = first;
  let top: string;
  for (let depth = 0; ; depth++) {
    const [here = '', above = ''] = shown.split('\n');
    top = topOf(here);
    if (above.trim() === '') break;
    if (depth === MAX_NESTING) throw new GitError(`${root} is nested in more than ${MAX_NESTING} superprojects`);
    shown = trackedGitSync(topOf(above), levels) ?? '';
  }
  belowTop(top, root);
  const own = new Map<string, TrackedEntry>();
  listWorkTree(top, '', own, 0);
  const around = listAround(top, realOf(root));
  const sorted = (list: Iterable<TrackedEntry>) => [...list].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const all = new Map(own);
  for (const [key, entry] of around.entries) if (!all.has(key)) all.set(key, entry);
  return {
    top,
    entries: sorted([...all.values()].filter((e) => e.enclosing === undefined || around.reached.has(e.path))),
    guard: { top: around.outermost, entries: sorted(all.values()) },
  };
}

/**
 * The one key a tracked path and a resolved file are compared by (PR #15 fourth Codex review): the absolute path, `/`
 * separated and folded (`fold`: NFC, then full case folding), so the index's spelling of a folder and the disk's real
 * path of it meet on a case- or normalisation-insensitive file system. The listing's ancestor check and the web
 * adapter's trust boundary (stored keys and looked-up keys alike) build every key with it.
 */
export function trackedKey(abs: string): string {
  return fold(path.resolve(abs).split(path.sep).join('/'));
}
/** The absolute path of a listing's `entry`, `top` being the listing's top. */
export const trackedPath = (top: string, entry: TrackedEntry): string => path.join(top, ...entry.path.split('/'));

/** The tracked-node_modules listing (trackedNodeModulesSync). */
export interface TrackedListing {
  top: string; // the root's own outermost work tree (superprojects followed)
  entries: TrackedEntry[]; // its node_modules, and the enclosing work trees' under each folder at or above the root
  guard: { top: string; entries: TrackedEntry[] }; // the outermost enclosing work tree, and every node_modules entry in it
}

// Every work tree around `top`, each folder above it that is a work tree's top, up to the outermost, found by plain
// discovery (the repository-selecting GIT_* variables removed) and listed with its own ls-files (gitlinks followed as
// for the root's): every node_modules entry, keyed from `top`; `reached` holds those under `<a>/node_modules` for a
// folder `a` at or above `root`.
function listAround(top: string, root: string): { outermost: string; entries: Map<string, TrackedEntry>; reached: Set<string> } {
  const entries = new Map<string, TrackedEntry>();
  let outermost = top;
  let depth = 0;
  for (let dir = path.dirname(top); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) {
      const shown = trackedGitSync(dir, ['rev-parse', '--show-toplevel'], 'discover');
      if (shown !== null && topOf(shown) === dir) {
        if (++depth > MAX_NESTING) throw new GitError(`${root} is nested in more than ${MAX_NESTING} work trees`);
        outermost = dir;
        const listed = new Map<string, TrackedEntry>();
        listWorkTree(dir, '', listed, 0, 'discover');
        for (const [rel, entry] of listed) {
          const key = path.relative(top, path.join(dir, ...rel.split('/'))).split(path.sep).join('/');
          if (!entries.has(key)) entries.set(key, { path: key, unlisted: entry.unlisted, enclosing: { top: dir, path: rel } });
        }
      }
    }
    if (path.dirname(dir) === dir) break;
  }
  // the folders at or above the root inside the outermost work tree, whose node_modules Node and npm's PATH reach
  const above: string[] = [];
  for (let a = root; within(outermost, a); a = path.dirname(a)) {
    above.push(a);
    if (a === outermost) break;
  }
  // compared as keys (trackedKey): the index spells the folders above the root as it does, the disk as it does
  const aboveKeys = above.map((a) => { const k = trackedKey(a); return k.endsWith('/') ? k : `${k}/`; });
  const reached = new Set<string>();
  for (const entry of entries.values()) {
    const key = trackedKey(path.join(entry.enclosing!.top, ...entry.enclosing!.path.split('/')));
    if (aboveKeys.some((a) => key.startsWith(a) && key.slice(a.length).split('/')[0] === 'node_modules')) reached.add(entry.path);
  }
  return { outermost, entries, reached };
}
const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

// The `<mode> <object> <stage>\t<path>` records of one `ls-files -z --stage` output.
function stageRecords(listed: string): { path: string; gitlink: boolean }[] {
  const records: { path: string; gitlink: boolean }[] = [];
  for (const record of listed.split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    if (tab === -1) throw new GitError(`git ls-files printed a record without a path: ${JSON.stringify(record)}`);
    records.push({ path: record.slice(tab + 1), gitlink: record.startsWith('160000 ') });
  }
  return records;
}

// Adds what the work tree at `dir` (its real path; `prefix`, its path below the outermost top, '' or ending in '/')
// tracks in node_modules folders, and what every gitlink in it holds.
function listWorkTree(dir: string, prefix: string, out: Map<string, TrackedEntry>, depth: number, mode: GitEnv = 'own'): void {
  const listing = ['ls-files', '-z', '--stage', '--full-name'];
  const add = (entry: string) => {
    if (!out.has(entry)) out.set(entry, { path: entry, unlisted: false });
  };
  let gitlinks = false;
  for (const r of stageRecords(trackedGitSync(dir, [...listing, '--', ':(top)'], mode) ?? '')) {
    gitlinks ||= r.gitlink;
    if (inNodeModulesFolder(prefix + r.path)) add(prefix + r.path);
  }
  if (!gitlinks) return;
  for (const r of stageRecords(submoduleListing(dir, listing, mode) ?? '')) {
    const entry = prefix + r.path;
    if (!r.gitlink) {
      if (inNodeModulesFolder(entry)) add(entry);
      continue;
    }
    // a gitlink git didn't recurse into: listed through the repository its folder holds, if it holds one
    const folder = path.join(dir, ...r.path.split('/'));
    const nested = new Map<string, TrackedEntry>();
    let listed = false;
    if (depth < MAX_NESTING && ownRepository(folder, mode)) {
      try {
        listWorkTree(realOf(folder), `${entry}/`, nested, depth + 1, mode);
        listed = true;
      } catch (err) {
        if (!(err instanceof GitError)) throw err; // git can't list it: unlisted, below
      }
    }
    if (listed) {
      for (const [k, v] of nested) if (!out.has(k)) out.set(k, v);
    } else {
      out.set(entry, { path: entry, unlisted: true });
    }
  }
}

// Whether `folder` holds a repository of its own (a `.git` there, and git's top for it is the folder itself), so that
// listing it never lists the repository around it instead.
function ownRepository(folder: string, mode: GitEnv = 'own'): boolean {
  if (!existsSync(path.join(folder, '.git'))) return false;
  try {
    return topOf(gitSync(folder, ['rev-parse', '--show-toplevel'], mode)) === realOf(folder);
  } catch {
    return false;
  }
}

// One word of a printed git command, for the reader's shell (issue #325)
const gitWord = (s: string) => printedUnless(/^[\w@%+=:,./-]+$/, s);

/**
 * The folder a refusal names for the listing's `entry`, relative to the outermost top in the index's spelling: the
 * package folder its first node_modules segment holds it in (`node_modules/x`, `node_modules/@scope/x`), or the entry
 * itself when it is an unlisted gitlink or names no package.
 */
export function committedPath(entry: TrackedEntry): string {
  if (entry.enclosing !== undefined) {
    const folder = committedPath({ path: entry.enclosing.path, unlisted: entry.unlisted });
    return path.join(entry.enclosing.top, ...folder.split('/')); // absolute: it isn't in the repository's own tree
  }
  if (entry.unlisted) return entry.path;
  const segments = entry.path.split('/');
  const at = fold(entry.path).split('/').indexOf('node_modules');
  if (at === -1) return entry.path;
  const end = segments[at + 1]?.startsWith('@') === true && at + 2 < segments.length ? at + 3 : at + 2;
  return segments.slice(0, Math.min(end, segments.length)).join('/');
}

/**
 * The working way out of a refusal for the listing's `entry` in the outermost work tree at `top` (its real path): the
 * command that takes `committedPath(entry)` out of the index of the work tree that tracks it. For one the outermost
 * work tree tracks, `git rm -r --cached ':(top)<folder>'`, which runs from anywhere in it; for one a submodule or
 * embedded repository tracks, `git -C <its path, repo-relative> rm -r --cached <the folder there>`, from the top.
 */
export function untrackCommand(top: string, entry: TrackedEntry): string {
  if (entry.enclosing !== undefined) {
    // run anywhere: the work tree that tracks it (the enclosing one, or a repository nested in it), by its absolute top
    const listed = entry.enclosing.top;
    const folder = committedPath(entry);
    let dir = path.dirname(path.join(listed, ...entry.enclosing.path.split('/')));
    while (dir !== listed && !isDirectory(dir)) dir = path.dirname(dir);
    let owner = listed;
    try {
      const shown = topOf(gitSync(dir, ['rev-parse', '--show-toplevel'], 'discover'));
      if (within(listed, shown)) owner = shown;
    } catch {
      // git can't say: the enclosing work tree's command
    }
    return `git -C ${gitWord(owner)} rm -r --cached ${gitWord(path.relative(owner, folder).split(path.sep).join('/'))}`;
  }
  const segments = entry.path.split('/');
  // the work tree that tracks it holds its folder (a gitlink's is the one around it); the nearest folder on disk asks
  let dir = path.join(top, ...segments.slice(0, -1));
  while (dir !== top && !isDirectory(dir)) dir = path.dirname(dir);
  let below = '';
  try {
    const rel = path.relative(top, topOf(gitSync(dir, ['rev-parse', '--show-toplevel'])));
    if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) below = rel.split(path.sep).join('/');
  } catch {
    // git can't say: the outermost work tree's command
  }
  const owner = below === '' ? 0 : below.split('/').length;
  const named = committedPath(entry).split('/');
  const folder = (named.length > owner ? named : segments).slice(owner).join('/');
  return owner === 0 ? `git rm -r --cached ${printedWord(`:(top)${folder}`)}` : `git -C ${gitWord(below)} rm -r --cached ${gitWord(folder)}`;
}
/** A refusal's way out for one tracked entry (untrackWayOut). */
export interface UntrackWayOut {
  path: string; // the entry's tracked path, shown as `folder` is
  folder: string; // committedPath(entry): top-relative when the izzy-ds root is the top, else absolute
  text: string; // `untrack it with <command>[ (in <top>)][, then delete <folder> and reinstall your dependencies]`
}

/**
 * The way out of a refusal for the listing's `entry`, composed once for every caller (the web adapter's refusals, Plan
 * 3's run-step refusal): `untrack it with <untrackCommand>`, then, since `git rm --cached` leaves the committed bytes on
 * disk, untracked, where they count as installed, `then delete <folder> and reinstall your dependencies`; a gitlink outside
 * node_modules delivers no bytes, so it is only untracked. `top` is the listing's top and `root` the izzy-ds root's real
 * path, where the user runs izzy-ds. When the root isn't the top (a root below it, or a submodule whose superproject
 * commits node_modules), the command names where to run it, ` (in <top>)`: run in a submodule root, `:(top)` would name
 * the submodule's own index. The paths are then absolute too, so the folder deleted is the one the refusal means. An
 * enclosing work tree's command (`git -C <its absolute top>`) runs anywhere, and its paths are absolute already.
 */
export function untrackWayOut(top: string, root: string, entry: TrackedEntry): UntrackWayOut {
  const atTop = root === top || entry.enclosing !== undefined;
  const shown = (rel: string) => (atTop || path.isAbsolute(rel) ? rel : path.join(top, ...rel.split('/')));
  const folder = shown(committedPath(entry));
  const tracked = entry.enclosing !== undefined ? trackedPath(top, entry) : shown(entry.path);
  const untrack = `untrack it with ${untrackCommand(top, entry)}${atTop ? '' : ` (in ${top})`}`;
  const text = entry.unlisted && !inNodeModulesFolder(entry.path) ? untrack : `${untrack}, then delete ${folder} and reinstall your dependencies`;
  return { path: tracked, folder, text };
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// The recursive listing; when git refuses it and is older than MIN_GIT_FOR_SUBMODULES, a GitError naming both
// versions instead of git's own refusal ("ls-files --recurse-submodules unsupported mode" before 2.36.0).
function submoduleListing(root: string, listing: readonly string[], mode: GitEnv = 'own'): string | null {
  try {
    return trackedGitSync(root, [...listing, '--recurse-submodules', '--', ':(top)'], mode);
  } catch (err) {
    if (err instanceof GitError && !(err instanceof GitOwnershipError)) {
      const found = gitVersionSync(root, mode);
      if (found !== null && olderThan(found, MIN_GIT_FOR_SUBMODULES)) {
        throw new GitError(`izzy-ds needs git \u2265 ${MIN_GIT_FOR_SUBMODULES} to list submodule files (found ${found})`);
      }
    }
    throw err;
  }
}
function gitVersionSync(root: string, mode: GitEnv = 'own'): string | null {
  try {
    return /\d+\.\d+(?:\.\d+)?/.exec(gitSync(root, ['--version'], mode))?.[0] ?? null;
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
function trackedGitSync(root: string, args: readonly string[], mode: GitEnv = 'own'): string | null {
  try {
    return gitSync(root, args, mode);
  } catch (err) {
    const dubious = err instanceof GitError ? DUBIOUS.exec(err.message) : null;
    if (dubious !== null) throw new GitOwnershipError((err as GitError).message, dubious[1]!);
    if (err instanceof GitError && !insideWorkTreeSync(root, mode)) return null;
    throw err;
  }
}

/**
 * The real path of the top folder of the git work tree `cwd` is in (`git rev-parse --show-toplevel`), or null outside
 * one. Real as `fs.promises.realpath` gives it (native: a case-folding file system answers with the folder's own case),
 * so it compares with another real path: git spells the top as GIT_WORK_TREE does, in any case (PR #15 Codex review).
 * A git that fails where a `.git` exists at or above `cwd` (dubious ownership, a broken repo) is a GitError, never "no
 * work tree"; so is a top that can't be resolved (GIT_WORK_TREE naming a folder that isn't there).
 */
export async function workTreeTop(cwd: string): Promise<string | null> {
  let top: string;
  try {
    top = (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '');
  } catch (err) {
    if (err instanceof GitError && !(await insideWorkTree(cwd))) return null;
    throw err;
  }
  if (top === '') return null;
  const spelled = path.resolve(cwd, top);
  try {
    return await realpath(spelled);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err));
    throw new GitError(`git's work tree top ${spelled} can't be resolved (${code}), so izzy-ds can't tell where the project ends`);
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
