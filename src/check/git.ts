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
import { accessSync, constants as fsConstants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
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
  'git is not installed or not on PATH outside the repository and node_modules folders: izzy-ds never runs a git from those (npm and npx put node_modules/.bin first on PATH); install git, or put its folder on PATH';

/** What findGit reads: PATH's value, the working folder, the environment, the izzy-ds roots, and the platform's rules. */
export interface GitLookup {
  pathEnv: string | undefined;
  cwd: string;
  env: NodeJS.ProcessEnv; // GIT_DIR, GIT_WORK_TREE, GIT_EXEC_PATH
  roots: readonly string[]; // the izzy-ds root and --root, when known: each refused, with every git work tree it is in
  platform: NodeJS.Platform;
}

// `file` (a real path) is inside the real folder `dir`, both compared folded (NFC, case), as APFS and NTFS compare them
const withinFolded = (dir: string, file: string, sep: string) => {
  const d = fold(dir);
  const f = fold(file);
  return f === d || f.startsWith(d.endsWith(sep) ? d : `${d}${sep}`);
};

// The value of `[core] worktree` in a git config file's text, or null: a minimal INI read (sections, `key = value`,
// quotes, backslash escapes, comments), the last one winning as in git. Not followed: an `include` or `includeIf` (git
// configuration is the developer's own, and a PATH entry into that work tree would be needed as well; design §7.2).
function coreWorktree(text: string): string | null {
  let core = false;
  let value: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    const header = /^\[\s*([^\]\s"]+)\s*("(?:[^"\\]|\\.)*")?\s*\]/.exec(line);
    if (header !== null) {
      core = header[1]!.toLowerCase() === 'core' && header[2] === undefined;
      line = line.slice(header[0].length).trim();
    }
    const entry = /^([A-Za-z][A-Za-z0-9-]*)\s*=(.*)$/.exec(line);
    if (core && entry !== null && entry[1]!.toLowerCase() === 'worktree') value = iniValue(entry[2]!);
  }
  return value;
}
function iniValue(raw: string): string {
  let out = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === '\\' && i + 1 < raw.length) {
      const next = raw[++i]!;
      out += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'b' ? '\b' : next;
    } else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '#' || c === ';')) break;
    else out += c;
  }
  return out.trim();
}

// The git folder for `from`: GIT_DIR (against the working folder), or the nearest `.git` folder at or above `from`, or
// the folder a `.git` file's `gitdir:` line names.
function gitFolderOf(from: string, cwd: string, env: NodeJS.ProcessEnv): string | null {
  if (env.GIT_DIR) return realOf(path.resolve(cwd, env.GIT_DIR));
  for (let dir = from; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    try {
      const st = statSync(dotGit);
      if (st.isDirectory()) return realOf(dotGit);
      const pointer = /^gitdir:\s*(.*?)\s*$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
      return pointer === undefined ? null : realOf(path.resolve(dir, pointer));
    } catch {
      // no .git here
    }
    if (path.dirname(dir) === dir) return null;
  }
}

// Each `core.worktree` the git folder's own config files name (its `config`, `config.worktree`, and a linked work
// tree's common `config`), resolved as git does: a relative one against the folder holding that config.
function configuredWorkTrees(gitFolder: string): string[] {
  const configs = [path.join(gitFolder, 'config'), path.join(gitFolder, 'config.worktree')];
  try {
    const common = readFileSync(path.join(gitFolder, 'commondir'), 'utf8').trim();
    if (common !== '') configs.push(path.join(path.resolve(gitFolder, common), 'config'));
  } catch {
    // not a linked work tree
  }
  const out: string[] = [];
  for (const file of configs) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const value = coreWorktree(text);
    if (value !== null && value !== '') out.push(realOf(path.resolve(path.dirname(file), value)));
  }
  return out;
}

/**
 * The folders a git the kit runs (or one git runs for it) may never come from, as real paths (PR #15 second Codex
 * review, P1): the working folder; each folder at or above it, or at or above an izzy-ds root, that holds a `.git`
 * entry; each root itself; GIT_WORK_TREE; and each `core.worktree` the git folder's own config files name (the git folder
 * from GIT_DIR, else the nearest `.git` folder or `gitdir:` file), read without running git.
 */
export function excludedFolders({ cwd, env, roots }: Pick<GitLookup, 'cwd' | 'env' | 'roots'>): string[] {
  const out = new Set<string>();
  const start = realOf(cwd);
  for (const from of [start, ...roots.map(realOf)]) {
    out.add(from);
    for (let dir = from; ; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, '.git'))) out.add(dir);
      if (path.dirname(dir) === dir) break;
    }
    const gitFolder = gitFolderOf(from, cwd, env);
    if (gitFolder !== null) for (const tree of configuredWorkTrees(gitFolder)) out.add(tree);
  }
  if (env.GIT_WORK_TREE) out.add(realOf(path.resolve(cwd, env.GIT_WORK_TREE)));
  return [...out];
}

/**
 * The git the kit runs, and the PATH its own children get. npm and npx put `<folder>/node_modules/.bin` first on PATH
 * for the folder they run in and each one above it, so a bare `git` ran a `node_modules/.bin/git` committed to the
 * repository before any trust check (Plan 3 confirmed a planted git runs); Windows also looks in the working folder
 * first. So PATH is walked in order, and an entry is skipped when it is empty or relative (the working folder), when
 * its real path has a `node_modules` segment, or lies inside one of the excludedFolders, compared folded. The first
 * regular, executable `git` in the rest (on Windows only `git.exe`), whose own real path passes the same test, is the
 * one. None: a GitError, never a bare `git`. git also puts GIT_EXEC_PATH first on its children's PATH, so one inside the
 * excluded folders is refused (one outside them is kept).
 */
export function findGit({ pathEnv, cwd, env, roots, platform }: GitLookup): { bin: string; trusted: string[] } {
  const windows = platform === 'win32';
  const name = windows ? 'git.exe' : 'git';
  const delimiter = windows ? ';' : ':';
  const sep = windows ? '\\' : '/';
  const refused = excludedFolders({ cwd, env, roots });
  const untrusted = (real: string) => inNodeModulesFolder(real.split(sep).join('/')) || refused.some((dir) => withinFolded(dir, real, sep));
  if (env.GIT_EXEC_PATH) {
    const execPath = path.resolve(cwd, env.GIT_EXEC_PATH);
    if (untrusted(realOf(execPath))) {
      throw new GitError(`GIT_EXEC_PATH points into the repository (${execPath}): izzy-ds won't run git with it; unset it or point it outside the repository`);
    }
  }
  const trusted: string[] = [];
  let bin: string | null = null;
  for (const entry of (pathEnv ?? '').split(delimiter)) {
    if (entry === '' || !path.isAbsolute(entry)) continue;
    let dir: string;
    try {
      dir = realpathSync.native(entry);
    } catch {
      continue;
    }
    if (untrusted(dir)) continue;
    trusted.push(entry);
    if (bin !== null) continue;
    const file = path.join(dir, name);
    try {
      const real = realpathSync.native(file);
      if (untrusted(real) || !statSync(real).isFile()) continue;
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
/**
 * The git for a call in `root` (findGit over this process's PATH, working folder and environment, and `root`), resolved
 * once per process for each: they don't change in a run, and a run's calls are in one or two roots.
 */
export function gitExecutable(root: string): { bin: string; trusted: string[] } {
  const env = process.env;
  const pathEnv = env[pathKey(env, process.platform)];
  const id = [pathEnv, process.cwd(), root, env.GIT_DIR, env.GIT_WORK_TREE, env.GIT_EXEC_PATH].map((v) => v ?? '').join('\0');
  let hit = found.get(id);
  if (hit === undefined) {
    hit = findGit({ pathEnv, cwd: process.cwd(), env, roots: [root], platform: process.platform });
    found.set(id, hit);
  }
  return hit;
}

const gitOptions = (root: string, trusted: readonly string[]) =>
  ({
    cwd: root,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
    // git's own children (a filter, a helper) see only the PATH entries findGit trusts, and never the working folder
    env: {
      ...process.env,
      [pathKey(process.env, process.platform)]: trusted.join(process.platform === 'win32' ? ';' : ':'),
      ...(process.platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1' } : {}),
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: '',
    },
  }) as const;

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
      found = gitExecutable(root);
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

/** `git` for a caller that can't wait (the web adapter's synchronous tool resolution): the same argv, options and errors. */
function gitSync(root: string, args: readonly string[]): string {
  try {
    // LC_ALL=C: insideWorkTreeSync reads git's own "not a git repository" line
    const found = gitExecutable(root);
    const options = gitOptions(root, found.trusted);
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
    found = gitExecutable(root);
  } catch {
    return null; // no git izzy-ds runs: nothing to compare with
  }
  return new Promise((resolve) => {
    execFile(found.bin, [...HARDENED, 'cat-file', 'blob', `HEAD:./${rel}`], { ...gitOptions(root, found.trusted), encoding: 'buffer' }, (err, stdout) =>
      resolve(err === null ? stdout : null),
    );
  });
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
export function trackedNodeModulesSync(root: string): { top: string; entries: TrackedEntry[] } | null {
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
  const out = new Map<string, TrackedEntry>();
  listWorkTree(top, '', out, 0);
  listEnclosing(top, realOf(root), levels, out);
  return { top, entries: [...out.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) };
}

// Adds what each work tree enclosing `top` tracks under `<a>/node_modules`, for each folder `a` at or above `root`
// inside it (see trackedNodeModulesSync), keyed from `top`.
function listEnclosing(top: string, root: string, levels: readonly string[], out: Map<string, TrackedEntry>): void {
  let inner = top;
  for (let dir = path.dirname(inner), depth = 0; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) {
      // the work tree there, and the superprojects around it
      let enclosing: string | null = null;
      let shown = trackedGitSync(dir, levels);
      for (let level = 0; shown !== null; level++) {
        const [here = '', above = ''] = shown.split('\n');
        enclosing = topOf(here);
        if (above.trim() === '') break;
        if (level === MAX_NESTING) throw new GitError(`${root} is nested in more than ${MAX_NESTING} superprojects`);
        shown = trackedGitSync(topOf(above), levels);
      }
      if (enclosing !== null && enclosing !== inner && within(enclosing, inner)) {
        if (++depth > MAX_NESTING) throw new GitError(`${root} is nested in more than ${MAX_NESTING} work trees`);
        const under = new Set<string>(); // fold(a) + '/' for each folder a at or above root inside it ('' for its top)
        for (let a = root; within(enclosing, a); a = path.dirname(a)) {
          const rel = path.relative(enclosing, a).split(path.sep).join('/');
          under.add(rel === '' ? '' : `${fold(rel)}/`);
          if (a === enclosing) break;
        }
        for (const r of stageRecords(trackedGitSync(enclosing, ['ls-files', '-z', '--stage', '--full-name', '--', ':(top)']) ?? '')) {
          const folded = fold(r.path);
          const reached = [...under].some((prefix) => folded.startsWith(prefix) && folded.slice(prefix.length).split('/')[0] === 'node_modules');
          if (!reached) continue;
          const key = path.relative(top, path.join(enclosing, ...r.path.split('/'))).split(path.sep).join('/');
          if (!out.has(key)) out.set(key, { path: key, unlisted: false, enclosing: { top: enclosing, path: r.path } });
        }
        inner = enclosing;
        dir = enclosing;
      }
    }
    if (path.dirname(dir) === dir) return;
  }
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
function listWorkTree(dir: string, prefix: string, out: Map<string, TrackedEntry>, depth: number): void {
  const listing = ['ls-files', '-z', '--stage', '--full-name'];
  const add = (entry: string) => {
    if (!out.has(entry)) out.set(entry, { path: entry, unlisted: false });
  };
  let gitlinks = false;
  for (const r of stageRecords(trackedGitSync(dir, [...listing, '--', ':(top)']) ?? '')) {
    gitlinks ||= r.gitlink;
    if (inNodeModulesFolder(prefix + r.path)) add(prefix + r.path);
  }
  if (!gitlinks) return;
  for (const r of stageRecords(submoduleListing(dir, listing) ?? '')) {
    const entry = prefix + r.path;
    if (!r.gitlink) {
      if (inNodeModulesFolder(entry)) add(entry);
      continue;
    }
    // a gitlink git didn't recurse into: listed through the repository its folder holds, if it holds one
    const folder = path.join(dir, ...r.path.split('/'));
    const nested = new Map<string, TrackedEntry>();
    let listed = false;
    if (depth < MAX_NESTING && ownRepository(folder)) {
      try {
        listWorkTree(realOf(folder), `${entry}/`, nested, depth + 1);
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
function ownRepository(folder: string): boolean {
  if (!existsSync(path.join(folder, '.git'))) return false;
  try {
    return topOf(gitSync(folder, ['rev-parse', '--show-toplevel'])) === realOf(folder);
  } catch {
    return false;
  }
}

const shellWord = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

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
    // run anywhere: the enclosing work tree, by its absolute top
    const folder = committedPath({ path: entry.enclosing.path, unlisted: entry.unlisted });
    return `git -C ${shellWord(entry.enclosing.top)} rm -r --cached ${shellWord(folder)}`;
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
  return owner === 0 ? `git rm -r --cached '${`:(top)${folder}`.replaceAll("'", "'\\''")}'` : `git -C ${shellWord(below)} rm -r --cached ${shellWord(folder)}`;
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
