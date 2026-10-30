// The commands a plan may run (spec §9.6: commands come only from code), and the runner that runs them. Every `run` step
// passes assertRunAllowed when the plan is made (finalizePlan) and again right before it runs (applyPlan). The runner
// spawns through cross-spawn with no shell, and no program is resolved from inside the repo: plan steps name bare
// programs (`npm`, `swift`), looked up on PATH outside the repo, and izzy-ds itself runs as
// `node <pkgRoot>/dist/cli/index.js`. But an install step runs the project's own install scripts and package-manager
// config (.npmrc, .pnpmfile.cjs, .yarnrc.yml), as `npm install` would: those are trusted like the project's build
// (Task 3 review I-2). Content committed under node_modules is not, so assertNoCommittedNodeModules refuses every run
// step while git tracks anything under a node_modules folder.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import spawn from 'cross-spawn';
import type { Compat } from '../../core/compat.js';
import { packageRoot } from '../../core/package-root.js';
import { isRepoPath } from '../../core/safe-fs.js';
import type { PackageManager } from '../../core/seams.js';
import { escapeControls } from './diff.js';
import { OwnershipError } from './ownership.js';
import { fold } from './paths.js';
import { PlanError, type LifecycleCommand } from './types.js';

export type CommandRunner = (argv: string[], opts: { cwd: string }) => Promise<{ code: number; stderr: string }>;
export interface PmCommands {
  install: string[]; // after a package.json edit
  frozen: string[]; // CI install from the lockfile
  addDevExact: string[]; // exact-version dev install (Plan 4's tool install)
  dirFlag: '--prefix' | '--dir' | '--cwd'; // always placed right after the binary
}

// Frozen all the way down: the run allowlist is built from this table, so nothing may change it at run time.
const frozen = (c: PmCommands): PmCommands =>
  Object.freeze({ install: Object.freeze(c.install), frozen: Object.freeze(c.frozen), addDevExact: Object.freeze(c.addDevExact), dirFlag: c.dirFlag }) as PmCommands;
export const PM_COMMANDS: Readonly<Record<PackageManager, PmCommands>> = Object.freeze({
  npm: frozen({ install: ['npm', 'install'], frozen: ['npm', 'ci'], addDevExact: ['npm', 'install', '--save-dev', '--save-exact'], dirFlag: '--prefix' }),
  pnpm: frozen({ install: ['pnpm', 'install'], frozen: ['pnpm', 'install', '--frozen-lockfile'], addDevExact: ['pnpm', 'add', '--save-dev', '--save-exact'], dirFlag: '--dir' }),
  'yarn-classic': frozen({ install: ['yarn', 'install'], frozen: ['yarn', 'install', '--frozen-lockfile'], addDevExact: ['yarn', 'add', '--dev', '--exact'], dirFlag: '--cwd' }),
  // Yarn Berry takes --cwd only as the very first argument (BaseCommand.ts in yarnpkg/berry)
  'yarn-berry': frozen({ install: ['yarn', 'install'], frozen: ['yarn', 'install', '--immutable'], addDevExact: ['yarn', 'add', '--dev', '--exact'], dirFlag: '--cwd' }),
});

// No argument can carry shell syntax, even where cross-spawn routes a Windows `.cmd` shim through cmd.exe.
const SAFE_ARG = /^[A-Za-z0-9@._/:=,+-]+$/;
const PLATFORMS: readonly string[] = ['web', 'ios', 'android'];
const PROVIDERS: readonly string[] = ['claude', 'codex', 'cursor'];
const IOS_KIT = '.izzy-ds/ios/';
const sameArgs = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
// A repo-relative POSIX path (no '..', empty, '.' or '\' segment, not absolute) that can't be read as a flag.
const relativeArg = (p: string | undefined): p is string => p !== undefined && isRepoPath(p) && !p.startsWith('-');

// Why `argv` isn't on the allowlist, or null when it is.
function runProblem(argv: readonly string[], compat: Compat, pm: PackageManager | null, packageDir: string): string | null {
  if (argv.length === 0) return 'an empty command';
  const unsafe = argv.find((a) => !SAFE_ARG.test(a));
  if (unsafe !== undefined) return `the argument ${JSON.stringify(unsafe)} holds a character outside [A-Za-z0-9@._/:=,+-]`;
  const [bin, ...rest] = argv;

  if (bin === 'npm' || bin === 'pnpm' || bin === 'yarn') {
    if (pm === null) return 'no package manager was detected for this plan';
    const pmc = PM_COMMANDS[pm];
    if (bin !== pmc.install[0]) return `this plan's package manager is ${pm}, which runs ${pmc.install[0]}, not ${bin}`;
    if (packageDir !== '.' && !isRepoPath(packageDir)) return `packageDir ${JSON.stringify(packageDir)} isn't "." or a repo-relative directory`;
    let args = rest;
    if (args[0] === pmc.dirFlag) {
      if (args[1] !== packageDir) return `${pmc.dirFlag} must name the plan's packageDir (${packageDir}), not ${JSON.stringify(args[1] ?? '')}`;
      args = args.slice(2);
    } else if (packageDir !== '.') {
      return `a package dir other than "." needs ${pmc.dirFlag} ${packageDir} right after ${bin}`;
    }
    if (sameArgs(args, pmc.install.slice(1))) return null;
    const add = pmc.addDevExact.slice(1);
    if (args.length > add.length && sameArgs(args.slice(0, add.length), add)) {
      for (const spec of args.slice(add.length)) {
        const at = spec.lastIndexOf('@');
        const name = at > 0 ? spec.slice(0, at) : '';
        if (name === 'izzy-ds') return 'adapters never install izzy-ds; its devDependency step does';
        const version = Object.hasOwn(compat.tools, name) ? compat.tools[name] : undefined;
        if (version === undefined) return `${JSON.stringify(spec)} is not <tool>@<version> for a tool in compat.json`;
        if (spec.slice(at + 1) !== version) return `${spec} is not the version compat.json pins (${name}@${version})`;
      }
      return null;
    }
    return `${bin} runs only ${pmc.install.join(' ')} or ${pmc.addDevExact.join(' ')} <tool>@<version>…`;
  }

  if (bin === 'izzy-ds') {
    if (sameArgs(rest, ['build'])) return null;
    if (rest[0] === 'tools' && rest[1] === 'fetch' && rest[2] !== undefined && PLATFORMS.includes(rest[2])) {
      let tail = rest.slice(3);
      if (tail[0] === '--root') {
        if (tail[1] !== '.' && !relativeArg(tail[1])) return `--root takes "." or a repo-relative directory, not ${JSON.stringify(tail[1] ?? '')}`;
        tail = tail.slice(2);
      }
      if (sameArgs(tail, []) || sameArgs(tail, ['--all'])) return null;
    }
    return "izzy-ds runs only 'build' and 'tools fetch <platform> [--root <dir>] [--all]'";
  }

  if (bin === 'swift') {
    const dir = rest[2];
    if (rest.length === 4 && rest[0] === 'package' && rest[1] === '--package-path' && rest[3] === 'resolve') {
      if (relativeArg(dir) && dir.startsWith(IOS_KIT) && dir.length > IOS_KIT.length) return null;
      return `--package-path must be a folder under ${IOS_KIT}, not ${JSON.stringify(dir)}`;
    }
    return 'swift runs only package --package-path <.izzy-ds/ios/…> resolve';
  }

  if (bin === 'xcodebuild') {
    const [action, flag, target] = rest;
    if (rest.length === 3 && action === '-resolvePackageDependencies' && (flag === '-project' || flag === '-workspace')) {
      const ext = flag === '-project' ? '.xcodeproj' : '.xcworkspace';
      if (relativeArg(target) && target.endsWith(ext)) return null;
      return `${flag} takes a repo-relative path ending in ${ext}, not ${JSON.stringify(target)}`;
    }
    return 'xcodebuild runs only -resolvePackageDependencies -project <…>.xcodeproj or -workspace <…>.xcworkspace';
  }

  if (bin === 'npx') {
    const impeccable = Object.hasOwn(compat.tools, 'impeccable') ? compat.tools.impeccable : undefined;
    const providers = rest[3]?.startsWith('--providers=') ? rest[3].slice('--providers='.length).split(',') : null;
    if (
      impeccable !== undefined &&
      rest.length === 5 &&
      rest[0] === `impeccable@${impeccable}` &&
      rest[1] === 'install' &&
      rest[2] === '-y' &&
      rest[4] === '--scope=project' &&
      providers !== null &&
      providers.every((p) => PROVIDERS.includes(p)) &&
      new Set(providers).size === providers.length
    ) {
      return null;
    }
    return `npx runs only impeccable@${impeccable ?? '<compat>'} install -y --providers=<claude,codex,cursor> --scope=project`;
  }

  return `${bin} is not a command izzy-ds runs`;
}

/**
 * Throws OwnershipError (rule `run-allowlist`) unless `argv` is one of the forms izzy-ds runs (Task 3's allowlist):
 * the plan's package manager installing, or adding exact compat versions as dev dependencies, with `<dirFlag>
 * <packageDir>` right after the binary; `izzy-ds build` and `izzy-ds tools fetch`; the iOS `swift package resolve` and
 * `xcodebuild -resolvePackageDependencies`; and the impeccable install. `command` names the lifecycle command in the
 * error (default `init`).
 */
export function assertRunAllowed(argv: string[], compat: Compat, pm: PackageManager | null, packageDir: string, command: LifecycleCommand = 'init'): void {
  const problem = runProblem(argv, compat, pm, packageDir);
  if (problem === null) return;
  throw new OwnershipError('', command, 'run-allowlist', `${command} may not run ${escapeControls(argv.join(' '))}: ${escapeControls(problem)} (rule run-allowlist)`);
}

/** The arguments of an allowed command that name repo paths (the iOS package dir, the Xcode project, --root). */
export function runPathArgs(argv: readonly string[]): string[] {
  if (argv[0] === 'swift') return [argv[3]!];
  if (argv[0] === 'xcodebuild') return [argv[3]!];
  const root = argv.indexOf('--root');
  return argv[0] === 'izzy-ds' && root !== -1 ? [argv[root + 1]!] : [];
}

const isInside = (dir: string, p: string): boolean => {
  const r = path.relative(dir, p);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
};

// PATH without the entries a repo could plant a program in: relative ones (`.`, '' and the like resolve against the
// working directory) and any inside the repo, by spelling or by real path (`node_modules/.bin`, a committed `bin/`).
async function outsidePath(value: string | undefined, repo: string): Promise<string[]> {
  const realRepo = await realpath(repo).catch(() => path.resolve(repo));
  const kept: string[] = [];
  for (const entry of (value ?? '').split(path.delimiter)) {
    if (entry === '' || !path.isAbsolute(entry) || isInside(path.resolve(repo), entry) || isInside(realRepo, entry)) continue;
    const real = await realpath(entry).catch(() => null);
    if (real !== null && !isInside(realRepo, real)) kept.push(entry);
  }
  return kept;
}

// The first `name` on `dirs` that is an executable file (with a PATHEXT extension on Windows), or null.
async function findProgram(name: string, dirs: readonly string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e !== '') : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (!(await stat(file)).isFile()) continue;
        if (process.platform !== 'win32') await access(file, constants.X_OK);
        return file;
      } catch {
        // absent or not executable: the next one
      }
    }
  }
  return null;
}

// The child's environment key for PATH (Windows spells it `Path`).
const pathKey = (env: NodeJS.ProcessEnv): string => Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';

/**
 * The environment a command runs with: `env` with its PATH replaced by `dirs` (outsidePath: none inside the repo), and on
 * Windows `NoDefaultCurrentDirectoryInExePath=1`, so cmd.exe and the `.cmd` shims it runs never look for a program in
 * the working directory, the repo (Task 3 review M-3; the first windows-latest CI run verifies it).
 */
export function childEnv(env: NodeJS.ProcessEnv, dirs: readonly string[], platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, [pathKey(env)]: dirs.join(platform === 'win32' ? path.win32.delimiter : path.posix.delimiter) };
  if (platform === 'win32') out.NoDefaultCurrentDirectoryInExePath = '1';
  return out;
}

const GIT_ARGS = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.file.allow=always', '-c', 'core.fsmonitor=false'];
// git with argument arrays (never a shell), resolved on PATH outside the repo; its stdout, or its error.
async function runGit(root: string, cwd: string, args: readonly string[]): Promise<{ out: string } | { error: string }> {
  const dirs = await outsidePath(process.env[pathKey(process.env)], root);
  const git = await findProgram('git', dirs, process.env);
  if (git === null) return { error: 'git was not found on PATH (outside the repo)' };
  const env = { ...childEnv(process.env, dirs), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
  return new Promise((resolve) => {
    execFile(git, [...GIT_ARGS, ...args], { cwd, env, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) resolve({ error: stderr.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? err.message });
      else resolve({ out: stdout });
    });
  });
}

// True when `root` or a folder above it holds a `.git` entry: only then can a git failure hide committed files.
async function underGit(root: string): Promise<boolean> {
  for (let dir = await realpath(root); ; dir = path.dirname(dir)) {
    if ((await lstat(path.join(dir, '.git')).catch(() => null)) !== null) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/**
 * Throws PlanError('run') while git tracks any path with a node_modules segment anywhere in the repo (Task 3, round 2,
 * I-2 and M-4, the tool-trust ruling; round 3: every run step, `izzy-ds build` included). Every run step executes code
 * reached through the project's node_modules: npm and npx put its `.bin` on PATH, and Node's `require` walks ancestor
 * folders, above packageDir and the izzy-ds root too. The message names the tracked path and the way out:
 * `git rm -r --cached <folder>`, or running the step by hand.
 * Round 3, row 3: the work tree is found with `git rev-parse --show-toplevel` (an izzy-ds root below the toplevel is
 * covered), every tracked path is listed from the top with `git ls-files -z --recurse-submodules` (a submodule's committed
 * node_modules is covered), and the segments are matched in JS with `fold` (`node_moduleſ`, case variants, ignorables).
 * One rev-parse and one ls-files per call; applyPlan makes it once. Outside a git work tree nothing is tracked; a git
 * that can't answer under a `.git` (at the root or above) is refused.
 */
export async function assertNoCommittedNodeModules(root: string, argv: readonly string[]): Promise<void> {
  const cmd = argv.join(' ');
  const cantCheck = (why: string) => new PlanError('run', `izzy-ds can't check for files committed under node_modules (${why}); it won't run ${cmd}`);
  const top = await runGit(root, root, ['rev-parse', '--show-toplevel']);
  if ('error' in top) {
    if (await underGit(root)) throw cantCheck(top.error);
    return; // not a git work tree: nothing under node_modules is committed
  }
  const toplevel = top.out.trim();
  const listed = await runGit(root, toplevel, ['ls-files', '-z', '--recurse-submodules', '--', ':(top)']);
  if ('error' in listed) throw cantCheck(listed.error);
  for (const tracked of listed.out.split('\0')) {
    if (tracked === '') continue;
    const segments = tracked.split('/');
    const at = segments.findIndex((seg) => fold(seg) === 'node_modules');
    if (at === -1) continue;
    const folder = segments.slice(0, at + 1).join('/');
    throw new PlanError(
      'run',
      `${tracked} is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, ` +
        `Node's require walks up to it), so izzy-ds won't run ${cmd}; remove ${folder} from git (git rm -r --cached ${folder}), or run the step yourself`,
    );
  }
}

const STDERR_KEPT = 64 * 1024; // the tail of a command's stderr kept for the error message

function spawnOnce(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    let stderr = '';
    // no shell; stdin closed, so no command can stop to ask a question; stdout shown, stderr kept for the message
    const child = spawn(file, args, { cwd, env, stdio: ['ignore', 'inherit', 'pipe'] });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT);
    });
    child.on('error', (e) => resolve({ code: 127, stderr: `${stderr}could not run ${file}: ${e.message}` }));
    child.on('close', (code, signal) => resolve({ code: code ?? (signal ? 128 : 1), stderr }));
  });
}

/**
 * The runner for allowed commands. `izzy-ds …` runs as `process.execPath <pkgRoot>/dist/cli/index.js …` (never through
 * PATH or npx); any other program is looked up on PATH, skipping relative entries and entries inside the repo (`cwd`),
 * and the child gets that PATH too (childEnv). So no program is resolved from inside the repo; but an install step runs
 * the project's own install scripts and package-manager config, as `npm install` would. It spawns through cross-spawn
 * with no `shell` option, so a Windows `.cmd` shim is escaped for cmd.exe. Stored paths stay POSIX; `path.join` converts
 * them only here. `pkgRoot` defaults to packageRoot().
 */
export function createRunner(pkgRoot?: string): CommandRunner {
  return async (argv, { cwd }) => {
    const [bin, ...args] = argv;
    if (bin === undefined) return { code: 127, stderr: 'no command' };
    const key = pathKey(process.env);
    const dirs = await outsidePath(process.env[key], cwd);
    const env = childEnv(process.env, dirs);
    if (bin === 'izzy-ds') return spawnOnce(process.execPath, [path.join(pkgRoot ?? packageRoot(), 'dist', 'cli', 'index.js'), ...args], cwd, env);
    const file = await findProgram(bin, dirs, env);
    if (file === null) return { code: 127, stderr: `${bin} was not found on PATH (outside the repo)` };
    return spawnOnce(file, args, cwd, env);
  };
}

export const defaultRunner: CommandRunner = createRunner();
