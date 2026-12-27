// `izzy-ds apply` (spec §9): applies the plan a planning command wrote to .izzy-ds/plan.json, after the developer has
// read it. Consent is decided by Task 2's applyConfirmation (the mark re-derived from the disk, never trusted from
// plan.json) and asked through ConfirmDeps; the digest of the plan it showed is what applyPlan applies. `--rollback`
// undoes an interrupted apply from its staged copies. Exit codes: 0 applied (or nothing to do), 1 the developer
// declined, 2 any error: a refused, stale, tampered or failed plan, or consent needed without a terminal.
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as pause } from 'node:timers/promises';
import type { Command } from 'commander';
import { GitError } from '../../check/git.js';
import { ConfigError } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import { ApplyError, NotSaid, adoptPending, applyPlan, assertApplyMayStart, finishStoppedRemove, printingFrom, rollbackPending, type ApplyOptions, type RollbackEnd } from '../../lifecycle/plan/apply.js';
import { applyConfirmation } from '../../lifecycle/plan/consent.js';
import { printedCli, printedSteps, readerPath, shellElsewhere } from '../../lifecycle/package.js';
import { leftAfterRemove } from '../../lifecycle/remove.js';
import { renderPlanDiff, changedSincePlanned } from '../../lifecycle/plan/diff.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { loadJournal } from '../../lifecycle/plan/journal.js';
import { assertDiffOfPlan, readPlan } from '../../lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../lifecycle/plan/run.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from '../../lifecycle/plan/types.js';
import { printedWord } from '../../lifecycle/shell.js';
import { exitCodeTwo, leave, line, plural, processIO, type CommandIO } from '../command-io.js';
import { printedTexts } from './init.js';

export interface ApplyCliOptions {
  yes?: boolean;
  rollback?: boolean;
  adopt?: boolean; // with --rollback (Task 3, round 16): take over a transaction whose record is lost or out of reach
  // the digest of the plan the developer reviewed (Codex re-check R4-1): init and sync print it in their apply command, and
  // apply applies that plan only, checked again under the checkout claim (applyPlan's confirmedDigest)
  plan?: string;
}
// How apply asks for consent (Task 16 shares it), modelled on Task 17's TrustDeps.
export interface ConfirmDeps {
  isTTY: boolean; // default: stdin and stdout are both terminals
  confirm(text: string): Promise<string>; // prints text and returns the typed answer
}
export interface ApplyDeps {
  confirm?: ConfirmDeps;
  runner?: CommandRunner; // tests
  pkgRoot?: string; // tests
  reportMs?: number; // tests: how long a rollback's report may take
}

/** The default ConfirmDeps: a readline question on the terminal. */
export function terminalConfirm(): ConfirmDeps {
  return {
    isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
    async confirm(text) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(text);
      } finally {
        rl.close();
      }
    },
  };
}

// Messages carry repo text (paths, a command's stderr): every terminal control is escaped.
const STATE_DIR = '.izzy-ds';
const NOT_SAID_MS = 5_000; // one line, for a stream somebody reads
const RUNS_EXECUTE = "they execute this project's install scripts and package-manager config (.npmrc, .pnpmfile.cjs, .yarnrc.yml)";

// The project root apply works in (PR #21 review): found as sync finds it (the walk up to .izzy-ds/config.json, or the
// global --root), so the plan a planning command wrote from a subfolder is the one applied. With no config to find, the
// current folder is the root when it holds a .izzy-ds folder: init's first plan creates the config, and an interrupted
// apply that was creating it (its journal there, or lost with only its staging folder left) is still finished there by
// --rollback, as every way out printed for it says.
async function applyRoot(io: CommandIO): Promise<string> {
  if (!io.findRoot) return io.root;
  try {
    return await io.findRoot();
  } catch (e) {
    if (e instanceof ConfigError && (await lstat(path.join(io.root, STATE_DIR)).then((st) => st.isDirectory(), () => false))) return io.root;
    throw e;
  }
}

// The plan's apply already began (the journal's `pending`) or finished (its entries): its files have moved on from what
// plan.diff shows, and applyPlan resumes it or says it is applied.
// A plan digest as --plan takes it: `sha256:<64 hex>`, or the 64 hex alone.
const DIGEST = /^(?:sha256:)?([0-9a-f]{64})$/;

async function underway(root: string, digest: string): Promise<boolean> {
  const journal = await loadJournal(root);
  return journal.pending?.id === digest || journal.entries.some((e) => e.id === digest);
}

export async function applyCommand(opts: ApplyCliOptions, io: CommandIO, deps: ApplyDeps = {}): Promise<0 | 1 | 2> {
  // Codex review A2-11: io.root is the shell's folder (processIO), so every way out the lifecycle entries print names the
  // project root with --root when the shell is elsewhere (`izzy-ds --root ../B apply --rollback` from A); fakeIO's root is
  // the project, so nothing is added there
  return printingFrom(io.root, () => applyBody(opts, io, deps));
}
async function applyBody(opts: ApplyCliOptions, io: CommandIO, deps: ApplyDeps): Promise<0 | 1 | 2> {
  // what a run says besides its result (Task 3, round 14, row 4: a staging folder no record of this user's claims)
  const note = (s: string) => io.out(line(`izzy-ds apply: ${s}`));
  // issue #139: what a finished rollback doesn't undo, printed after its outcome and on the same stream
  const lines: string[] = [];
  const left = (s: string) => void lines.push(line(`izzy-ds apply: ${s}`));
  let root = io.root;
  let packageDir: string | undefined; // the plan's, once it is read
  // issue #71: a command in an error as the reader's shell runs it, naming the root when that shell is elsewhere (init's
  // printedTexts). A way out the engine rendered already names its root and stays; one a failed step's own izzy-ds printed
  // at the root doesn't.
  const said = async (e: Error) => (await printedTexts([e.message], root, packageDir, deps.pkgRoot, io.root))[0]!;
  // issue #309: a rollback's end is printed in one write while its record is there, and the record goes once that is out
  let reported: RollbackEnd | null = null;
  const report = async (end: RollbackEnd, late: AbortSignal) => {
    const rest = lines.splice(0).join(''); // gone from `lines`, so a write that failed isn't followed by half of it elsewhere
    const failed = end.error === null ? null : line(`izzy-ds apply: ${await said(end.error)}`);
    if (late.aborted) return; // its time ended while it was rendered: the locks are gone, and the next run says it
    if (failed !== null) await print('err', failed + rest);
    else await print('out', [`izzy-ds apply --rollback: restored ${plural(end.restored.length, 'file')}`, ...end.restored.map((p) => `  ${p}`)].map(line).join('') + rest);
    reported = end;
  };
  let printedOn: 'out' | 'err' = 'err'; // the last print's stream: the one a report didn't get out on
  const print = async (to: 'out' | 'err', s: string) => {
    printedOn = to;
    await (io.print?.(to, s) ?? io[to](s));
  };
  try {
    if (opts.adopt && !opts.rollback) {
      io.err(line('izzy-ds apply: --adopt goes only with --rollback (apply --rollback --adopt)'));
      return 2;
    }
    if (opts.plan !== undefined && opts.rollback) {
      io.err(line('izzy-ds apply: --plan goes with an apply, not with --rollback'));
      return 2;
    }
    const reviewed = opts.plan === undefined ? undefined : DIGEST.exec(opts.plan)?.[1];
    if (opts.plan !== undefined && reviewed === undefined) {
      io.err(line(`izzy-ds apply: --plan takes the plan digest its planning command printed (sha256:<64 hex>), not ${JSON.stringify(opts.plan)}`));
      return 2;
    }
    const confirmedPlan = reviewed === undefined ? undefined : `sha256:${reviewed}`;
    root = await applyRoot(io);
    const pkg = deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot }; // the printed commands' version (tests)
    const within = deps.reportMs === undefined ? {} : { reportMs: deps.reportMs };
    if (opts.rollback) {
      const restored = opts.adopt ? await adoptPending(root, io.env, { note, left, report, ...within, ...pkg }) : await rollbackPending(root, io.env, { note, left, report, ...within, ...pkg });
      if (reported !== null) return 0;
      io.out(line(`izzy-ds apply --rollback: restored ${plural(restored.length, 'file')}`));
      for (const p of restored) io.out(line(`  ${p}`));
      for (const s of lines) io.out(s);
      return 0;
    }

    // the transaction gate first (Task 3, round 14, row 2): another run's pending transaction, and what this run may write,
    // are decided before consent and before anything is made, the per-user folder included
    await assertApplyMayStart(root, io.env);
    await finishStoppedRemove(root, { env: io.env, note, ...pkg }); // R13: before plan.json is read, and before consent
    let plan: Plan | null = null;
    try {
      plan = await readPlan(root);
      packageDir = plan.packageDir;
    } catch (e) {
      if (!(e instanceof PlanError && e.code === 'missing')) throw e; // applyPlan says what a missing plan means
    }
    if (confirmedPlan !== undefined && plan !== null && plan.digest !== confirmedPlan) {
      // another planning run replaced the plan the developer reviewed (R4-1): nothing is applied
      const cli = await printedCli(root, plan.packageDir, deps.pkgRoot, io.root);
      // Codex re-check 3 S4-3: the plan and diff named as the reader's shell reaches them (readerPath), the same checkout
      // the rooted retry names
      const [planAt, diffAt] = await Promise.all([readerPath(root, io.root, PLAN_PATH), readerPath(root, io.root, PLAN_DIFF_PATH)]);
      io.err(
        line(
          `izzy-ds apply: ${planAt} is now plan ${plan.digest}, not the plan ${confirmedPlan} this command names (another planning run replaced it), ` +
            `so nothing was applied; read ${diffAt} again, then run ${cli} apply --plan ${printedWord(plan.digest)}`,
        ),
      );
      return 2;
    }
    let consented = opts.yes === true;
    // how the developer confirmed this plan: at the prompt, or by reading plan.diff (an unmarked plan, or --yes)
    let prompted = false;
    // a plan with conflicts is refused by applyPlan whatever the answer, so nobody is asked about it
    if (plan !== null && plan.conflicts.length === 0) {
      const confirm = deps.confirm ?? terminalConfirm();
      // the refusal's retry names this root as the shell at io.root runs it (R2-7, R3-4)
      const needed = await applyConfirmation(root, plan, { isTTY: confirm.isTTY, yes: consented, cwd: io.root, ...pkg }, io.env);
      if (needed.kind === 'refuse') {
        io.err(line(`izzy-ds apply: ${needed.message}`));
        return needed.exitCode;
      }
      if (needed.kind === 'ask') {
        io.out(await renderPlanDiff(root, plan)); // re-rendered from the plan, never read from plan.diff
        // review 1 U07: it reads the files as they are now; a begun apply's own writes are not a change since planning
        if (!(await underway(root, plan.digest))) for (const n of await changedSincePlanned(root, plan, plan.steps)) io.out(line(n));
        const runs = plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command.join(' ')] : []));
        // what run steps execute besides the command itself (the tool-trust ruling, review I-2)
        if (runs.length > 0) io.out(line(`this plan runs ${runs.join(', ')}; ${RUNS_EXECUTE}`));
        const answer = await confirm.confirm(needed.prompt);
        if (answer.trim() !== needed.answer) {
          io.err(line(`izzy-ds apply: not applied (the answer wasn't ${needed.answer})`));
          return 1;
        }
        consented = true;
        prompted = true;
      } else if (!(await underway(root, plan.digest))) {
        // no prompt (an unmarked plan, or --yes): what the developer read is plan.diff, which must be this plan's (Codex
        // review A1-1, A2-3, A4-1); a resumed or already applied plan was read before its apply began
        await assertDiffOfPlan(root, plan, deps.pkgRoot, io.root); // its way out as the shell at io.root runs it (R4-4)
      }
    }

    // Codex re-check R2-6: the review is checked again where the apply decides to start fresh, under the checkout claim
    // (applyPlan's `review`, cross item d/2): a transaction seen pending above can roll back before the claim is taken
    const review = plan !== null && !prompted ? { review: (p: Plan) => assertDiffOfPlan(root, p, deps.pkgRoot, io.root) } : {};
    const applyOpts: ApplyOptions = {
      confirmedDigest: confirmedPlan ?? plan?.digest ?? '',
      consented,
      env: io.env,
      today: () => io.today(),
      ...(deps.runner ? { runner: deps.runner } : {}),
      ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}),
      ...review,
      note,
      left,
      report,
      ...within,
    };
    const result = await applyPlan(root, applyOpts);
    if (result.status === 'nothing-to-apply') io.out(line('izzy-ds apply: nothing to apply'));
    else if (result.status === 'already-applied') io.out(line('izzy-ds apply: this plan is already applied'));
    else if (plan?.command === 'remove') {
      // Task 16: what the remove leaves, for the developer to delete if they want it gone (izzy-ds deletes none)
      io.out(line(`izzy-ds apply: izzy-ds is removed (${plural(result.applied, 'step')} applied)`));
      const left = await leftAfterRemove(root, plan);
      const shown = (rel: string) => readerPath(root, io.root, rel);
      if (left.state.length > 0) io.out(line(`izzy-ds apply: kept as project files; delete them yourself if you no longer want them: ${(await Promise.all(left.state.map(shown))).join(', ')}`));
      if (left.folders.length > 0) io.out(line(`izzy-ds apply: folders left holding no file; delete them yourself if they aren't yours: ${(await Promise.all(left.folders.map(shown))).join(', ')}`));
      for (const n of plan.notes) io.out(line(`izzy-ds apply: ${n}`));
    } else {
      io.out(line(`izzy-ds apply: applied ${plural(result.applied, 'step')}`));
      // plan.next as the shell at io.root runs it now (R1-9, R3-10, R4-3): each izzy-ds step in printedCli's form, with
      // the install this apply made, and --root when that shell would reach another project; the other steps run at the root
      const next = await printedSteps(result.next, root, plan?.packageDir ?? '.', deps.pkgRoot, io.root);
      if ((await shellElsewhere(root, io.root)) && next.some((n, i) => n === result.next[i])) io.out(line(`izzy-ds apply: run the other next steps in ${await realpath(root).catch(() => path.resolve(root))}`));
      for (const n of next) io.out(line(n));
    }
    return 0;
  } catch (e) {
    if (reported !== null && (reported as RollbackEnd).error === e) return 2; // printed already
    if (e instanceof NotSaid) {
      // on the stream that may still be read; bounded too, as it can be the same pipe. The locks are gone, the record says it all
      const text = line(`izzy-ds apply: ${e.message}`); // complete as it is: rendering it could wait for what the report waited for
      await Promise.race([print(printedOn === 'err' ? 'out' : 'err', text).catch(() => undefined), pause(deps.reportMs ?? NOT_SAID_MS, undefined, { ref: false })]);
      return 2;
    }
    if (e instanceof ApplyError) {
      io.err(line(`izzy-ds apply: ${await said(e)}`));
      for (const s of lines) io.err(s);
      return 2;
    }
    if (e instanceof PlanError || e instanceof OwnershipError || e instanceof UnsafePathError || e instanceof ConfigError || e instanceof GitError) {
      io.err(line(`izzy-ds apply: ${e instanceof PlanError ? await said(e) : e.message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('apply')
    .description('apply .izzy-ds/plan.json, the plan a planning command wrote, after you have read .izzy-ds/plan.diff')
    .option('--yes', 'apply without asking, after you have read the plan diff')
    .option('--rollback', 'undo an interrupted apply from the copies it staged')
    .option('--plan <digest>', 'apply only this plan: the digest its planning command printed')
    .option('--adopt', "with --rollback: take over an interrupted apply whose record is lost or out of reach, then roll it back")
    .exitOverride(exitCodeTwo)
    .action(async (opts: ApplyCliOptions, command: Command) => {
      leave(await applyCommand(opts, processIO((command.optsWithGlobals() as { root?: string }).root)));
    });
}
