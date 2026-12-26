// The commands a plan may run (spec §9.6: commands come only from code), and the runner that runs them. Every `run` step
// passes assertRunAllowed when the plan is made (finalizePlan) and again right before it runs (applyPlan). The runner
// spawns through cross-spawn with no shell, and no program is resolved from inside the repo: plan steps name bare
// programs (`npm`, `swift`), looked up on PATH outside the repo, and izzy-ds itself runs as
// `node <pkgRoot>/dist/cli/index.js`. But an install step runs the project's own install scripts and package-manager
// config (.npmrc, .pnpmfile.cjs, .yarnrc.yml), as `npm install` would: those are trusted like the project's build
// (Task 3 review I-2). Content committed under node_modules is not, so assertNoCommittedNodeModules refuses every run
// step while git tracks anything under a node_modules folder (the shared listing, check/git.ts).
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import spawn from 'cross-spawn';
import { GitError, committedPath, trackedNodeModulesSync, untrackWayOut, type TrackedEntry } from '../../check/git.js';
import type { Compat } from '../../core/compat.js';
import { invisibleCodePoint } from '../../core/invisible.js';
import { SAFE_ARG } from '../shell.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { packageRoot } from '../../core/package-root.js';
import { isRepoPath } from '../../core/safe-fs.js';
import type { PackageManager } from '../../core/seams.js';
import { escapeControls } from './diff.js';
import { enclosingCheckouts } from '../user-dir.js';
import { fold, isKitAuthoredPath } from './paths.js';
import { OwnershipError } from './ownership.js';
import { PlanError, type LifecycleCommand } from './types.js';

// `cwd`: the folder the child starts in; `repo` (Codex review A3-3; re-check R1-11): the folder the executable lookup is
// anchored at (PATH entries, and programs whose real path is, inside it skipped): the work tree's top around the izzy-ds
// root (assertNoCommittedNodeModules returns it) when there is one, so a folder beside the root in the same checkout is
// inside too; absent, `cwd`.
export type CommandRunner = (argv: string[], opts: { cwd: string; repo?: string }) => Promise<{ code: number; stderr: string }>;
/** A command's outcome: its exit code and the tail of its stderr. */
export interface CommandOutcome {
  code: number;
  stderr: string;
  started?: boolean; // false: the spawn itself failed, so no child ran (issue #139)
}
/**
 * A command resolved for its spawn (Codex re-check 3, S3-3): the real path of the program, its arguments, folder and
 * environment; or, when it can't be started (no such program outside the repo), the outcome that says so.
 */
export type ResolvedCommand = { file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv } | CommandOutcome;
/**
 * The runner in two halves (S3-3): `resolve` does every async lookup (PATH entries, stat, realpath), and `spawn` starts the
 * resolved program synchronously (child_process.spawn forks before it returns), so apply can recheck the launch boundary
 * between them with nothing awaited between that check and the start. createRunner's CommandRunner carries both; a test's
 * plain CommandRunner (the seam) is called whole, right after the recheck.
 */
export interface SplitRunner {
  resolve(argv: string[], opts: { cwd: string; repo?: string }): Promise<ResolvedCommand>;
  spawn(resolved: ResolvedCommand): Promise<CommandOutcome>;
}
/** The two halves of `runner` when it has them (createRunner's, or a test's that mirrors it), else null. */
export const splitOf = (runner: CommandRunner): SplitRunner | null => {
  const r = runner as CommandRunner & Partial<SplitRunner>;
  return typeof r.resolve === 'function' && typeof r.spawn === 'function' ? { resolve: r.resolve.bind(r), spawn: r.spawn.bind(r) } : null;
};
export interface PmCommands {
  install: string[]; // after a package.json edit
  frozen: string[]; // CI install from the lockfile
  dirFlag: '--prefix' | '--dir' | '--cwd'; // always placed right after the binary
}

// Frozen all the way down: the run allowlist is built from this table, so nothing may change it at run time.
const frozen = (c: PmCommands): PmCommands =>
  Object.freeze({ install: Object.freeze(c.install), frozen: Object.freeze(c.frozen), dirFlag: c.dirFlag }) as PmCommands;
export const PM_COMMANDS: Readonly<Record<PackageManager, PmCommands>> = Object.freeze({
  npm: frozen({ install: ['npm', 'install'], frozen: ['npm', 'ci'], dirFlag: '--prefix' }),
  pnpm: frozen({ install: ['pnpm', 'install'], frozen: ['pnpm', 'install', '--frozen-lockfile'], dirFlag: '--dir' }),
  'yarn-classic': frozen({ install: ['yarn', 'install'], frozen: ['yarn', 'install', '--frozen-lockfile'], dirFlag: '--cwd' }),
  // Yarn Berry takes --cwd only as the very first argument (BaseCommand.ts in yarnpkg/berry)
  'yarn-berry': frozen({ install: ['yarn', 'install'], frozen: ['yarn', 'install', '--immutable'], dirFlag: '--cwd' }),
});

// No argument can carry shell syntax, even where cross-spawn routes a Windows `.cmd` shim through cmd.exe. A packageDir
// argument (`--prefix <packageDir>`, `-C`, `--cwd`) passes it too: every lifecycle command gates packageDir through
// detect.ts's safePackageDir before it plans, whose characters SAFE_ARG takes, so the two agree.
// SAFE_ARG (shell.ts) is its one definition; the plan's preview shows an argument it takes as it is (review L05).
const PLATFORMS: readonly string[] = ['web', 'ios', 'android'];
const PROVIDERS: readonly string[] = ['claude', 'codex', 'cursor'];
const IOS_KIT = '.izzy-ds/ios/';
/**
 * Codex re-check R4-5 (cross item c/1): `izzy-ds build --only-delete=<p>,<p>` deletes nothing its plan didn't name. One
 * argument (the run allowlist's character set has `=` and `,`, and a kit-authored segment holds no `,`); `--only-delete=`
 * names none. Each path is a kit-authored path under the output folder (OUTPUT_DIR), named once.
 */
export const ONLY_DELETE = '--only-delete=';
export const onlyDeleteArg = (paths: readonly string[]): string => `${ONLY_DELETE}${paths.join(',')}`;
/** The paths an `--only-delete=` value names (`''`: none). */
export const onlyDeletePaths = (value: string): string[] => (value === '' ? [] : value.split(','));
/**
 * Why an `--only-delete=` value isn't allowed, or null. Codex re-check 3 S1-10: one pass, a repeat found through a set, so
 * the check costs one path-rule check per named path (`work.paths` counts them; tests read it), never paths squared.
 */
export function onlyDeleteProblem(value: string, work: { paths: number } = { paths: 0 }): string | null {
  const seen = new Set<string>();
  for (const p of onlyDeletePaths(value)) {
    work.paths++;
    if (!isKitAuthoredPath(p) || !p.startsWith(`${OUTPUT_DIR}/`) || seen.has(p)) {
      return `--only-delete names kit-authored paths under ${OUTPUT_DIR}/, each once, not ${JSON.stringify(p)}`;
    }
    seen.add(p);
  }
  return null;
}
/**
 * Codex re-check 4 T3-6, T4-2 (a/cross §1): `izzy-ds build --only-delete=<…> --only-write=<p>,<p>` writes outside the
 * output folder only a destination its plan named (runBuild's allowWrites). One argument; each path a repo path outside it holding
 * no `,`, named once; `--only-write=` names none.
 */
export const ONLY_WRITE = '--only-write=';
export const onlyWriteArg = (paths: readonly string[]): string => `${ONLY_WRITE}${paths.join(',')}`;
/**
 * Codex pass 5 U4-2, review 1 H01. Whether `p`'s first segment is the output folder (OUTPUT_DIR) spelled another way that a
 * checkout can resolve to the same folder: another letter case, a letter whose full case fold differs from its lowercase
 * (APFS here resolves `tokenſ-dist` to tokens-dist/), a default-ignorable character (HFS+ drops some), or a trailing '.'
 * or ' ' (Windows discards them). Compared through the kit's full path fold (paths.ts `fold`) after dropping trailing
 * dots and spaces, so where the comparison can't prove the name distinct it is an alias. Decided from the spelling
 * alone, on every platform (no filesystem probing); the planner (setup.ts nameableWrites), this allowlist
 * (onlyWriteProblem) and the approved plan's build (runBuild) all ask it.
 */
export function isDistCaseAlias(p: string): boolean {
  const first = p.split('/')[0]!;
  return first !== OUTPUT_DIR && fold(first).replace(/[. ]+$/u, '') === OUTPUT_DIR;
}
/** How isDistCaseAlias's spellings are named in the three refusals that ask it. */
export const DIST_ALIAS_WHY = `${OUTPUT_DIR} spelled another way (letter case, a folded letter such as \u017f, an ignorable character, or a trailing dot or space)`;
/** Why an `--only-write=` value isn't allowed, or null: one pass through a set, as onlyDeleteProblem. */
export function onlyWriteProblem(value: string, work: { paths: number } = { paths: 0 }): string | null {
  const seen = new Set<string>();
  for (const p of onlyDeletePaths(value)) {
    work.paths++;
    if (isDistCaseAlias(p)) return `--only-write names ${JSON.stringify(p)}, whose first folder is ${DIST_ALIAS_WHY}: a case-insensitive or Windows checkout takes it for a path in ${OUTPUT_DIR}/`;
    if (!isRepoPath(p) || p.startsWith('-') || p === OUTPUT_DIR || p.startsWith(`${OUTPUT_DIR}/`) || p.includes(',') || seen.has(p)) {
      return `--only-write names repo paths outside ${OUTPUT_DIR}/, each once, not ${JSON.stringify(p)}`;
    }
    seen.add(p);
  }
  return null;
}
const sameArgs = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
// A repo-relative POSIX path (no '..', empty, '.' or '\' segment, not absolute) that can't be read as a flag.
const relativeArg = (p: string | undefined): p is string => p !== undefined && isRepoPath(p) && !p.startsWith('-');

// The forms of command the allowlist takes. Issue #139: what each leaves in the project is stated in run-leaves.ts, whose
// table and test are keyed by this type, so a form added here has to say what its command leaves.
export const RUN_FORMS = ['install', 'build', 'tools-fetch', 'swift-resolve', 'xcode-resolve', 'impeccable'] as const;
export type RunForm = (typeof RUN_FORMS)[number];
const verdict = (problem: string | null, form: RunForm): string | { form: RunForm } => problem ?? { form };

// The form of an allowed command, or why `argv` isn't on the allowlist.
function judge(argv: readonly string[], compat: Compat, pm: PackageManager | null, packageDir: string): string | { form: RunForm } {
  if (argv.length === 0) return 'an empty command';
  // Review H20: the container of `xcodebuild -resolvePackageDependencies` is judged below as a typed repo-relative path
  // (spaces and non-ASCII letters are ordinary in an Xcode project's name), and so is a workspace's scheme (review L04);
  // every other argument stays in SAFE_ARG.
  const typed = argv[0] !== 'xcodebuild' ? [] : argv.length === 4 ? [3] : argv.length === 6 ? [3, 5] : [];
  const unsafe = argv.find((a, i) => !typed.includes(i) && !SAFE_ARG.test(a));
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
    if (sameArgs(args, pmc.install.slice(1))) return { form: 'install' };
    // PR #29 review F01: no planner emits a package-manager add (an unplanned manifest edit); the tools an adapter
    // drives are a planned package.json edit followed by this install, as the wire installs izzy-ds
    return `${bin} runs only ${pmc.install.join(' ')}`;
  }

  if (bin === 'izzy-ds') {
    if (sameArgs(rest, ['build'])) return { form: 'build' };
    if (rest.length === 2 && rest[0] === 'build' && rest[1]!.startsWith(ONLY_DELETE)) return verdict(onlyDeleteProblem(rest[1]!.slice(ONLY_DELETE.length)), 'build');
    if (rest.length === 3 && rest[0] === 'build' && rest[1]!.startsWith(ONLY_DELETE) && rest[2]!.startsWith(ONLY_WRITE)) {
      return verdict(onlyDeleteProblem(rest[1]!.slice(ONLY_DELETE.length)) ?? onlyWriteProblem(rest[2]!.slice(ONLY_WRITE.length)), 'build');
    }
    if (rest[0] === 'tools' && rest[1] === 'fetch' && rest[2] !== undefined && PLATFORMS.includes(rest[2])) {
      let tail = rest.slice(3);
      if (tail[0] === '--root') {
        if (tail[1] !== '.' && !relativeArg(tail[1])) return `--root takes "." or a repo-relative directory, not ${JSON.stringify(tail[1] ?? '')}`;
        tail = tail.slice(2);
      }
      if (sameArgs(tail, []) || sameArgs(tail, ['--all'])) return { form: 'tools-fetch' };
    }
    return `izzy-ds runs only 'build [--only-delete=<${OUTPUT_DIR}/ paths>] [--only-write=<paths outside ${OUTPUT_DIR}/>]' and 'tools fetch <platform> [--root <dir>] [--all]'`;
  }

  if (bin === 'swift') {
    const dir = rest[2];
    if (rest.length === 4 && rest[0] === 'package' && rest[1] === '--package-path' && rest[3] === 'resolve') {
      if (relativeArg(dir) && dir.startsWith(IOS_KIT) && dir.length > IOS_KIT.length) return { form: 'swift-resolve' };
      return `--package-path must be a folder under ${IOS_KIT}, not ${JSON.stringify(dir)}`;
    }
    return 'swift runs only package --package-path <.izzy-ds/ios/…> resolve';
  }

  if (bin === 'xcodebuild') {
    // Review L04: xcodebuild takes a workspace only with a scheme (Xcode 27.0 exits 64 without one), so the workspace form
    // is exactly `-workspace <path> -scheme <scheme>`, and the project form takes none.
    const [action, flag, target, schemeFlag, scheme] = rest;
    const project = rest.length === 3 && flag === '-project';
    const workspace = rest.length === 5 && flag === '-workspace' && schemeFlag === '-scheme';
    if (action !== '-resolvePackageDependencies' || (!project && !workspace)) {
      return 'xcodebuild runs only -resolvePackageDependencies -project <…>.xcodeproj or -workspace <…>.xcworkspace -scheme <scheme>';
    }
    // Review L05: the typed operands hold no character a reader of the plan can't see or tell from a space (asked first,
    // so the refusal names the code point)
    const hidden = (what: string, value: string | undefined) => {
      const code = value === undefined ? undefined : invisibleCodePoint(value);
      return code === undefined ? null : `${what} ${JSON.stringify(value)} holds ${code}, a character a reader can't see or tell from a space`;
    };
    const unseen = hidden(flag, target) ?? (workspace ? hidden('-scheme', scheme) : null);
    if (unseen !== null) return unseen;
    const ext = project ? '.xcodeproj' : '.xcworkspace';
    if (!relativeArg(target) || !target.endsWith(ext)) return `${flag} takes a repo-relative path ending in ${ext}, not ${JSON.stringify(target)}`;
    if (workspace && (scheme === undefined || scheme === '' || scheme.startsWith('-'))) {
      return `-scheme takes a scheme's name (not empty, not starting with "-"), not ${JSON.stringify(scheme ?? '')}`;
    }
    return { form: 'xcode-resolve' };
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
      return { form: 'impeccable' };
    }
    return `npx runs only impeccable@${impeccable ?? '<compat>'} install -y --providers=<claude,codex,cursor> --scope=project`;
  }

  return `${bin} is not a command izzy-ds runs`;
}

/**
 * Throws OwnershipError (rule `run-allowlist`) unless `argv` is one of the forms izzy-ds runs (Task 3's allowlist):
 * the plan's package manager installing (never adding: a manifest edit is a planned step), with `<dirFlag>
 * <packageDir>` right after the binary; `izzy-ds build` and `izzy-ds tools fetch`; the iOS `swift package resolve` and
 * `xcodebuild -resolvePackageDependencies`; and the impeccable install. `command` names the lifecycle command in the
 * error (default `init`).
 */
export function assertRunAllowed(argv: string[], compat: Compat, pm: PackageManager | null, packageDir: string, command: LifecycleCommand = 'init'): void {
  const problem = judge(argv, compat, pm, packageDir);
  if (typeof problem !== 'string') return;
  throw new OwnershipError('', command, 'run-allowlist', `${command} may not run ${escapeControls(argv.join(' '))}: ${escapeControls(problem)} (rule run-allowlist)`);
}

/** The form of `argv` when the allowlist takes it (assertRunAllowed), or null. */
export function runFormOf(argv: readonly string[], compat: Compat, pm: PackageManager | null, packageDir: string): RunForm | null {
  const judged = judge(argv, compat, pm, packageDir);
  return typeof judged === 'string' ? null : judged.form;
}

/**
 * The arguments of an allowed command that name repo paths (the iOS package dir, the Xcode project, --root, and the
 * package dir a package manager's `--prefix`/`--dir`/`--cwd` names, right after its binary): runStep resolves each inside
 * the repo right before it spawns, so a package dir that became a link to another checkout is refused (Codex A2-2).
 */
export function runPathArgs(argv: readonly string[]): string[] {
  if (argv[0] === 'swift') return [argv[3]!];
  if (argv[0] === 'xcodebuild') return [argv[3]!];
  if ((argv[0] === 'npm' || argv[0] === 'pnpm' || argv[0] === 'yarn') && (argv[1] === '--prefix' || argv[1] === '--dir' || argv[1] === '--cwd')) {
    return [argv[2]!];
  }
  const root = argv.indexOf('--root');
  return argv[0] === 'izzy-ds' && root !== -1 ? [argv[root + 1]!] : [];
}

const isInside = (dir: string, p: string): boolean => {
  const r = path.relative(dir, p);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
};

// PATH without the entries a repo could plant a program in: relative ones (`.`, '' and the like resolve against the
// working directory) and any inside the repo, by spelling or by real path (`node_modules/.bin`, a committed `bin/`).
async function outsidePath(value: string | undefined, repo: string, anchors: readonly string[]): Promise<string[]> {
  const kept: string[] = [];
  for (const entry of (value ?? '').split(path.delimiter)) {
    if (entry === '' || !path.isAbsolute(entry) || isInside(path.resolve(repo), entry) || insideAny(anchors, entry)) continue;
    const real = await realpath(entry).catch(() => null);
    if (real !== null && !insideAny(anchors, real)) kept.push(entry);
  }
  return kept;
}

const insideAny = (anchors: readonly string[], p: string): boolean => anchors.some((a) => isInside(a, p));

// Codex re-check 3 S1-5. Invariant: no program is found, and no PATH entry kept, whose path lies in any checkout that
// holds `repo`: its own folder and work tree, and every checkout its `.git` file links it into (a linked worktree's main
// checkout, a submodule's superproject, however that one holds its git dir: user-dir's enclosingCheckouts), each as a
// real path. The runner computes them itself, so every launch has them whatever its caller passed as `repo`.
async function lookupAnchors(repo: string): Promise<string[]> {
  const realRepo = await realpath(repo).catch(() => path.resolve(repo));
  const anchors = [realRepo];
  for (const top of await enclosingCheckouts(realRepo)) {
    const real = await realpath(top).catch(() => top);
    if (!anchors.includes(real)) anchors.push(real);
  }
  return anchors;
}

// The real path of the first `name` on `dirs` that is an executable file (with a PATHEXT extension on Windows) whose real
// path is outside the repo (`realRepo`), or null: a global tool that links back into the checkout is skipped (Codex A1-13),
// as a PATH folder inside it is (outsidePath). The real path is what is spawned (R1-11), so a link swapped after the check
// can't lead the spawn somewhere the check never looked.
async function findProgram(name: string, dirs: readonly string[], env: NodeJS.ProcessEnv, anchors: readonly string[]): Promise<string | null> {
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((e) => e !== '') : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (!(await stat(file)).isFile()) continue;
        const real = await realpath(file);
        if (insideAny(anchors, real)) continue;
        if (process.platform !== 'win32') await access(real, constants.X_OK);
        return real;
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

const RUN_TRUST =
  "every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it)";

// What the listing found: its first `entry` in the root's outermost work tree at `top`, and how many folders are
// committed (committedPath).
interface Committed {
  top: string;
  entry: TrackedEntry;
  count: number;
}

// The refusal for `found`. Its way out is check/git.ts untrackWayOut, the one composition every refusal uses (round 6,
// row 5): untrack the folder, naming where to run the command when the izzy-ds root (`here`, its real path) isn't the
// top, then delete it and reinstall; the paths absolute when the root isn't the top.
function committedRefusal({ top, entry, count }: Committed, here: string, cmd: string): PlanError {
  const way = untrackWayOut(top, here, entry);
  if (entry.unlisted) {
    return new PlanError(
      'run',
      `${way.path} is a submodule or embedded repository git can't list (its folder holds no repository of its own), so izzy-ds can't tell ` +
        `what it commits under node_modules, and ${RUN_TRUST}; izzy-ds won't run ${cmd}; run the step yourself, check ${way.path} out, or ${way.text}`,
    );
  }
  const others = count - 1;
  const more = others === 0 ? '' : `, as ${others} other folder${others === 1 ? ' is' : 's are'}`;
  return new PlanError('run', `${way.path} is committed under node_modules${more}, and ${RUN_TRUST}; izzy-ds won't run ${cmd}; run the step yourself, or ${way.text}`);
}

/**
 * Throws PlanError('run') while git tracks any path in a node_modules folder anywhere in the repository (Task 3, round 2,
 * I-2 and M-4, the tool-trust ruling; round 3: every run step, `izzy-ds build` included). Every run step executes code
 * reached through the project's node_modules: npm and npx put its `.bin` on PATH, and Node's `require` walks ancestor
 * folders, above packageDir and the izzy-ds root too.
 *
 * What is tracked comes from the one shared listing, check/git.ts trackedNodeModulesSync, and its up-front refusal set
 * (`entries`): the root's outermost work tree (a root that is a submodule counts its superproject; submodules, gitlinks
 * git doesn't recurse into and embedded repositories, each listed through its own repository; a gitlink it can't list is
 * refused), and, round 5 row 1, every enclosing work tree no gitlink names (a main checkout around a linked worktree, an
 * outer repository around an untracked one), under each folder at or above the root. Segments are matched folded, so
 * `node_moduleſ` counts. The message names the first tracked path, how many other folders are committed, and the way out
 * (committedRefusal). Which git runs, and the PATH its children see, is check/git.ts's (findGit: never one from an empty
 * or relative PATH entry or a node_modules folder, round 5 row 2). Outside a git work tree nothing is tracked; git
 * failing in one, or not found, is refused, naming why. Returns the root's work tree top (its superprojects followed),
 * the boundary the runner's executable lookup is anchored at (R1-11), or null outside a git work tree.
 */
export async function assertNoCommittedNodeModules(root: string, argv: readonly string[]): Promise<string | null> {
  const cmd = argv.join(' ');
  let found: Committed | null = null;
  let top: string | null = null;
  try {
    const listed = trackedNodeModulesSync(root);
    top = listed?.top ?? null;
    const entry = listed?.entries[0];
    if (listed !== null && entry !== undefined) {
      found = { top: listed.top, entry, count: new Set(listed.entries.map(committedPath)).size };
    }
  } catch (err) {
    if (err instanceof GitError) throw new PlanError('run', `izzy-ds can't check for files committed under node_modules (${err.message}); it won't run ${cmd}`);
    throw err;
  }
  if (found !== null) throw committedRefusal(found, await realpath(root), cmd);
  return top;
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
    child.on('error', (e) => resolve({ code: 127, stderr: `${stderr}could not run ${file}: ${e.message}`, ...(child.pid === undefined ? { started: false } : {}) }));
    child.on('close', (code, signal) => resolve({ code: code ?? (signal ? 128 : 1), stderr }));
  });
}

/**
 * The runner for allowed commands. `izzy-ds …` runs as `process.execPath <pkgRoot>/dist/cli/index.js …` (never through
 * PATH or npx); any other program is looked up on PATH, skipping relative entries and entries inside the repo (`repo`, else `cwd`),
 * and the child gets that PATH too (childEnv). So no program is resolved from inside the repo; but an install step runs
 * the project's own install scripts and package-manager config, as `npm install` would. It spawns through cross-spawn
 * with no `shell` option, so a Windows `.cmd` shim is escaped for cmd.exe. Stored paths stay POSIX; `path.join` converts
 * them only here. `pkgRoot` defaults to packageRoot(). Called whole it resolves, then spawns; its `resolve` and `spawn`
 * (SplitRunner) let apply recheck the launch boundary between the two (S3-3).
 */
export function createRunner(pkgRoot?: string): CommandRunner & SplitRunner {
  const resolve: SplitRunner['resolve'] = async (argv, { cwd, repo = cwd }) => {
    const [bin, ...args] = argv;
    if (bin === undefined) return { code: 127, stderr: 'no command' };
    const key = pathKey(process.env);
    const anchors = await lookupAnchors(repo);
    const dirs = await outsidePath(process.env[key], repo, anchors);
    const env = childEnv(process.env, dirs);
    if (bin === 'izzy-ds') return { file: process.execPath, args: [path.join(pkgRoot ?? packageRoot(), 'dist', 'cli', 'index.js'), ...args], cwd, env };
    const file = await findProgram(bin, dirs, env, anchors);
    if (file === null) return { code: 127, stderr: `${bin} was not found on PATH (outside the repo)` };
    return { file, args, cwd, env };
  };
  // synchronous up to the fork: spawnOnce's executor calls spawn before it returns; nothing is looked up here
  const spawnResolved: SplitRunner['spawn'] = (r) => ('file' in r ? spawnOnce(r.file, r.args, r.cwd, r.env) : Promise.resolve({ code: r.code, stderr: r.stderr }));
  const run: CommandRunner = async (argv, opts) => spawnResolved(await resolve(argv, opts));
  return Object.assign(run, { resolve, spawn: spawnResolved });
}

export const defaultRunner: CommandRunner = createRunner();
