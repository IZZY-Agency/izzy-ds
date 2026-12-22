// `izzy-ds doctor` (spec §9.5, Plan 3 Task 22): read-only. Prints one line per item, `<status> <area>: <message>`, in
// the areas' order, each izzy-ds command in it in the form the reader's terminal runs (printedTexts), or the items as
// stored with --json (as `check --json` prints its report). Exit codes as `check`'s: 0 with no problem (ok and info
// items only), 1 with one, 2 when the check itself couldn't run (a config or baseline error), with every area still
// printed. Without --rendered izzy-ds starts no project build and writes nothing of its own into the project (code the
// project supplies to its own compiler can still have effects: spec §9.5); with it, the rendered stage and the source
// checks that need a build run as `check` runs them.
import type { Command } from 'commander';
import { escapeControls } from '../../check/format.js';
import { withHint } from '../../check/hints.js';
import { adapters as registeredAdapters } from '../../adapters/index.js';
import { diagnose, type DoctorDeps, type DoctorItem } from '../../lifecycle/doctor.js';
import { GitError } from '../../check/git.js';
import { printedTexts } from '../../lifecycle/package.js';
import { exitCodeTwo, processIO, type CommandIO } from '../command-io.js';
import { ConfigError, FILE_FIELD } from '../../core/config.js';

export interface DoctorCliOptions {
  rendered?: boolean;
  offline?: boolean;
  json?: boolean;
}
export type DoctorCliDeps = Partial<Omit<DoctorDeps, 'env'>>;

const oneLine = (s: string): string => s.replace(/[\r\n\u2028\u2029]+/g, ' ');
const line = (s: string): string => `${escapeControls(oneLine(s))}\n`;
// as check.ts: JSON.stringify leaves DEL, the C1 and bidi controls and U+2028/2029 literal, and a terminal acts on them
const JSON_UNSAFE = /[\u007F-\u009F\p{Bidi_Control}\u2028\u2029]/gu;
const safeJson = (value: unknown): string =>
  JSON.stringify(value, null, 2).replace(JSON_UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

export async function doctorCommand(opts: DoctorCliOptions, io: CommandIO, deps: DoctorCliDeps = {}): Promise<0 | 1 | 2> {
  let root: string;
  try {
    root = io.findRoot === undefined ? io.root : await io.findRoot();
  } catch (err) {
    // no root to diagnose (review 1 D03): one problem item, on stdout as every doctor report is, so --json stays JSON
    if (!(err instanceof ConfigError) && !(err instanceof GitError)) throw err;
    const why = err instanceof ConfigError && err.field !== FILE_FIELD ? `config error at ${err.field}: ${err.message}` : err.message;
    const items: DoctorItem[] = [{ area: 'kit', status: 'problem', message: `${why}; or, from another folder, name the project's root with --root <folder>` }];
    if (opts.json) io.out(`${safeJson(items)}\n`);
    else io.out(`${line(`problem kit: ${items[0]!.message}`)}${line('doctor: 1 problem')}`);
    return 2;
  }
  const doctorDeps: DoctorDeps = { adapters: deps.adapters ?? registeredAdapters, env: io.env };
  if (deps.runCheck !== undefined) doctorDeps.runCheck = deps.runCheck;
  if (deps.git !== undefined) doctorDeps.git = deps.git;
  if (deps.pkgRoot !== undefined) doctorDeps.pkgRoot = deps.pkgRoot;
  const { items, packageDir, checkFailed, leftOut } = await diagnose(root, { rendered: opts.rendered === true, offline: opts.offline === true }, doctorDeps);
  if (opts.json) io.out(`${safeJson(items)}\n`);
  else {
    const text = await printedTexts(root, packageDir, deps.pkgRoot, io.root);
    for (const i of items) io.out(line(`${i.status} ${i.area}: ${text(i.message)}`));
    const n = items.filter((i) => i.status === 'problem').length;
    const found = n > 0 ? `${n} problem${n === 1 ? '' : 's'}` : leftOut > 0 ? 'no problems in what it looked at' : 'no problems';
    // the count is the platforms lines' own; here only where to look (review 1 of #172, 9)
    io.out(line(withHint(`doctor: ${found}`, leftOut > 0 ? 'the platforms lines above name what it did not run' : '')));
  }
  if (checkFailed) return 2;
  return items.some((i) => i.status === 'problem') ? 1 : 0;
}

export function register(program: Command): void {
  program
    .command('doctor')
    .description('report what is stale, missing or out of date in this izzy-ds setup, and how ready each platform is for the next level (read-only)')
    .option(
      '--rendered',
      "also run what needs a build of the project, as izzy-ds check does: the rendered stage, Android Lint and the iOS String Catalog check; those builds write their output, and their checks run folders in .izzy-ds/cache/; doctor itself writes no config, baseline or last report; without this flag izzy-ds starts no project build and writes nothing of its own into the project; code the project supplies to its own compiler (a Tailwind plugin) can still have effects",
    )
    .option('--offline', "don't ask a consumer's home for its releases (the online check runs git as it is configured, as sync does)")
    .option('--json', 'print the items as JSON')
    .exitOverride(exitCodeTwo)
    .action(async (opts: DoctorCliOptions, command: Command) => {
      process.exitCode = await doctorCommand(opts, processIO((command.optsWithGlobals() as { root?: string }).root));
    });
}
