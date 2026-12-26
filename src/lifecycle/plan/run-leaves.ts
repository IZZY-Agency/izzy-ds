// Issue #139: what each command izzy-ds may run is known to leave in the project beyond the plan's own paths, and what a
// person does about it. A rollback restores the plan's files only; it deletes nothing a command wrote, and says so with
// these lines. The table is keyed by the forms of the run allowlist (run.ts), and what varies is read from the command
// itself (the providers, `--only-write`, the package path, the Xcode container), so no plan or record holds anything new.
import { lstat, opendir } from 'node:fs/promises';
import path from 'node:path';
import { withHint } from '../../check/hints.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { readTextCappedNoLink, resolveInside } from '../../core/safe-fs.js';
import type { PackageManager } from '../../core/seams.js';
import { isMissing } from '../errno.js';
import { IMPECCABLE_LEAVES, IMPECCABLE_RELEASES, installOf, registersImpeccable } from '../impeccable.js';
import { escapeControls } from './diff.js';
import { ONLY_WRITE, onlyDeletePaths, type RunForm } from './run.js';
import { PLAN_PATH } from './types.js';

/** The plan's facts an entry needs: `lockfile` is the one its install rewrites, whose folder a workspace installs into. */
export interface RunAt {
  packageManager: PackageManager | null;
  packageDir: string;
  lockfile?: string;
}
export interface RunLeaves {
  form: RunForm;
  shown: string; // the command as a line names it
  paths: string[]; // a folder ends in '/'; in impeccable's, a `*` in a last segment stands for any text
  more?: true; // the command writes other files too, and doesn't say which
  hooks: string[]; // files a team shares with the command: named while they register a hook it wrote, or can't be checked
}

/** The form of a planned command by its shape alone, or null. Both forms of impeccable's: with `--prefix=/` and without. */
export function formOf(argv: readonly string[]): RunForm | null {
  const [bin, first, second] = argv;
  if (bin === 'npm' || bin === 'pnpm' || bin === 'yarn') return argv.at(-1) === 'install' ? 'install' : null;
  if (bin === 'izzy-ds') return first === 'build' ? 'build' : first === 'tools' && second === 'fetch' ? 'tools-fetch' : null;
  if (bin === 'swift') return first === 'package' && argv.at(-1) === 'resolve' ? 'swift-resolve' : null;
  if (bin === 'xcodebuild') return first === '-resolvePackageDependencies' ? 'xcode-resolve' : null;
  return installOf(argv) === null ? null : 'impeccable';
}

const below = (dir: string, rel: string) => (dir === '.' ? rel : `${dir}/${rel}`);
// What Yarn's own installs leave beside node_modules (its Plug'n'Play files and install state), seen in a real install
const YARN_BERRY = ['.pnp.cjs', '.pnp.loader.mjs', '.yarn/unplugged/', '.yarn/install-state.gz'];

type Entry = (argv: readonly string[], at: RunAt) => Pick<RunLeaves, 'paths'> & Partial<Pick<RunLeaves, 'shown' | 'hooks' | 'more'>>;
const TABLE: Record<RunForm, Entry> = {
  // the lockfile is one of the plan's own paths, so the rollback restores it
  install: (_argv, { packageManager, packageDir, lockfile }) => {
    const dirs = [...new Set([...(lockfile === undefined ? [] : [path.posix.dirname(lockfile)]), packageDir])];
    return { paths: dirs.flatMap((d) => ['node_modules/', ...(packageManager === 'yarn-berry' ? YARN_BERRY : [])].map((p) => below(d, p))) };
  },
  // `--only-write=` names every file outside the output folder the build may write; a build without it doesn't say, so its
  // line says there may be more and lists no guess
  build: (argv) => {
    const only = argv.find((a) => a.startsWith(ONLY_WRITE));
    return {
      shown: argv.slice(0, 2).join(' '), // without its arguments, which can name hundreds of paths
      ...(only === undefined ? { paths: [`${OUTPUT_DIR}/`], more: true } : { paths: [`${OUTPUT_DIR}/`, ...onlyDeletePaths(only.slice(ONLY_WRITE.length))] }),
    };
  },
  'tools-fetch': () => ({ paths: [] }), // nothing in the project: the tools go in the per-user izzy-ds cache
  'swift-resolve': (argv) => ({ paths: [`${argv[3]}/.build/`, `${argv[3]}/Package.resolved`] }),
  'xcode-resolve': (argv) => ({ paths: [`${argv[3]}/${argv[2] === '-project' ? 'project.xcworkspace/' : ''}xcshareddata/swiftpm/Package.resolved`] }),
  impeccable: (argv) => {
    const { installer, agents } = installOf(argv)!;
    const release = Object.hasOwn(IMPECCABLE_RELEASES, installer) ? IMPECCABLE_RELEASES[installer]! : Object.values(IMPECCABLE_RELEASES).at(-1)!;
    return { paths: agents.flatMap((a) => IMPECCABLE_LEAVES[a]), hooks: [...new Set(agents.flatMap((a) => release.hooks[a].map((h) => h.file)))] };
  },
};

/** What `argv` is known to leave, or null when izzy-ds has no entry for it. */
export function leavesOf(argv: readonly string[], at: RunAt): RunLeaves | null {
  const form = formOf(argv);
  return form === null ? null : { form, shown: escapeControls(argv.join(' ')), hooks: [], ...TABLE[form](argv, at) };
}

/** The most entries of a folder a note reads to find one that matches a pattern. */
export const AGENT_ENTRIES_MAX = 1000;
// Whether `rel` is on disk now; `pattern`: its `*` stands for any text (else it is part of a name, as in My*App.xcodeproj). One
// that can't be looked at counts as there: the person is told where to look. 'part': no match among the entries read, and more.
async function isThere(root: string, rel: string, pattern: boolean): Promise<boolean | 'part'> {
  try {
    if (!pattern) return (await lstat(await resolveInside(root, rel.replace(/\/$/, ''))), true);
    const [before, after] = path.posix.basename(rel).split('*') as [string, string];
    const dir = await opendir(await resolveInside(root, path.posix.dirname(rel)));
    try {
      for (let n = 0; ; n++) {
        const entry = await dir.read();
        if (entry === null) return false;
        if (n === AGENT_ENTRIES_MAX) return 'part';
        if (entry.name.startsWith(before) && entry.name.endsWith(after)) return true;
      }
    } finally {
      await dir.close();
    }
  } catch (e) {
    return !isMissing(e);
  }
}
const HOOK_FILE_MAX = 1024 * 1024;
// Whether a hook file registers impeccable's hooks: read bounded and through no link, and 'unknown' when that can't say
async function hooksIn(root: string, rel: string): Promise<'registered' | 'none' | 'unknown'> {
  try {
    const { text, tooLarge } = await readTextCappedNoLink(root, rel, HOOK_FILE_MAX);
    const found = tooLarge ? null : registersImpeccable(rel, text);
    return found === null ? 'unknown' : found ? 'registered' : 'none';
  } catch (e) {
    return isMissing(e) ? 'none' : 'unknown';
  }
}
/** How far a command got: it ended with exit 0; this run started it and it didn't; or a stop left no word of whether it began. */
export type RunReached = 'ran' | 'began' | 'maybe';
const REACHED: Record<RunReached, string> = { ran: 'ran', began: 'began', maybe: 'may have run' };
const LOOK = 'look at git status, ignored files too';

/** The general line, for a command whose own can't be worked out; 'no plan': because plan.json isn't this apply's any more. */
export const unknownRunLine = (index: number, reached: RunReached, why?: 'no plan'): string =>
  withHint(`the apply ${REACHED[reached]} a command at step ${index + 1}, and izzy-ds can't tell what it left${why === undefined ? '' : `, because ${PLAN_PATH} no longer holds this apply's plan`}`, LOOK);

/**
 * What a rolled-back apply says of step `index`'s command, as one sentence, or null when nothing it is known to leave is on
 * disk (a build that doesn't say what it writes always gets one). `restores` says whether the rollback answers for a path itself (it restored or listed it); `lockfile` whether it
 * put the lockfile back, or kept and listed the team's changed one; `install` says how the reader runs the install again.
 */
export async function runLeftLine(
  root: string,
  index: number,
  argv: readonly string[],
  reached: RunReached,
  at: RunAt,
  opts: { restores: (rel: string) => boolean; lockfile?: 'restored' | 'kept'; install: string },
): Promise<string | null> {
  const did = `step ${index + 1} ${REACHED[reached]}`;
  const leaves = leavesOf(argv, at);
  if (leaves === null) return withHint(`${did} ${escapeControls(argv.join(' '))}, and izzy-ds doesn't know what it left`, LOOK);
  const own = (rel: string) => !opts.restores(rel);
  const looked = await Promise.all(leaves.paths.filter(own).map(async (rel) => ({ rel, is: await isThere(root, rel, leaves.form === 'impeccable' && rel.includes('*')) })));
  const paths = looked.filter((p) => p.is !== false).map((p) => escapeControls(p.rel));
  const inPart = looked.filter((p) => p.is === 'part').map((p) => `${path.posix.dirname(p.rel)}/`);
  const states = await Promise.all(leaves.hooks.filter(own).map(async (rel) => ({ rel, is: await hooksIn(root, rel) })));
  const [hooks, unchecked] = (['registered', 'unknown'] as const).map((is) => states.filter((s) => s.is === is).map((s) => s.rel)) as [string[], string[]];
  if (paths.length === 0 && hooks.length === 0 && unchecked.length === 0 && leaves.more !== true) return null;
  const wrote = `${did} ${leaves.shown}, and the rollback doesn't undo what it ${reached === 'ran' ? 'wrote' : 'may have written'}`;
  if (leaves.form === 'impeccable') {
    // the places hold the team's own files too (an agent named impeccable-reviewer.md), so nothing here says to delete one
    const files = hooks.join(' and ');
    const said = [
      `${wrote}${paths.length === 0 ? '' : ` in ${paths.join(', ')}`}`,
      ...(inPart.length === 0 ? [] : [`izzy-ds couldn't check ${inPart.join(' and ')} whole, because ${inPart.length === 1 ? 'it holds' : 'they hold'} too many files`]),
      ...(hooks.length === 0 ? [] : [`impeccable's hooks are registered in ${files}, and your agent tools go on running them`]),
      ...(unchecked.length === 0 ? [] : [`izzy-ds couldn't check ${unchecked.join(' and ')} for impeccable's hooks, so look at ${unchecked.length === 1 ? 'it' : 'them'} too`]),
    ].join('; ');
    const undo = [
      ...(paths.length === 0 ? [] : ["look in those places, remove what its installer added and keep your team's own agents and files"]),
      ...(hooks.length === 0 ? [] : [`take only impeccable's hooks out of ${files}`]),
    ];
    return withHint(said, undo.length === 0 ? '' : `impeccable has no uninstall command: if you don't want it here, ${undo.join(', and ')}`);
  }
  const more = leaves.more !== true ? '' : paths.length === 0 ? ': the build may have written its outputs' : ', and the build may have written its other outputs too';
  const said = `${wrote}${paths.length === 0 ? '' : ` in ${paths.join(', ')}`}${more}`;
  if (leaves.form === 'install') {
    const made = paths.join(' and ');
    // an install now could rewrite the lockfile the rollback just kept for them
    if (opts.lockfile === 'kept') return withHint(said, `your lockfile was kept as you changed it, and ${made} may not match it: look at it against package.json before you install again`);
    return withHint(said, opts.lockfile === 'restored' ? `the lockfile is restored, and ${made} may no longer match it: ${opts.install}` : `${made} may no longer match the lockfile: ${opts.install}`);
  }
  // never "restore the file": it can hold changes of the team's that git has no copy of
  return withHint(said, 'look at each one (git status --ignored shows what is new or changed) and undo only what the command changed: your own changes may be in the same file; delete a file only if this run made it');
}
