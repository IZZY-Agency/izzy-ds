// `izzy-ds apply` (spec §9): applies the plan a planning command wrote to .izzy-ds/plan.json, after the developer has
// read it. Consent is decided by Task 2's applyConfirmation (the mark re-derived from the disk, never trusted from
// plan.json) and asked through ConfirmDeps; the digest of the plan it showed is what applyPlan applies. `--rollback`
// undoes an interrupted apply from its staged copies. Exit codes: 0 applied (or nothing to do), 1 the developer
// declined, 2 any error: a refused, stale, tampered or failed plan, or consent needed without a terminal.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { GitError } from '../../check/git.js';
import { ConfigError } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import { ApplyError, adoptPending, applyPlan, assertApplyMayStart, printingFrom, rollbackPending } from '../../lifecycle/plan/apply.js';
import { applyConfirmation } from '../../lifecycle/plan/consent.js';
import { renderPlanDiff } from '../../lifecycle/plan/diff.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { loadJournal } from '../../lifecycle/plan/journal.js';
import { assertDiffOfPlan, readPlan } from '../../lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../lifecycle/plan/run.js';
import { PlanError, type Plan } from '../../lifecycle/plan/types.js';
import { exitCodeTwo, line, plural, processIO, type CommandIO } from '../command-io.js';

export interface ApplyCliOptions {
  yes?: boolean;
  rollback?: boolean;
  adopt?: boolean; // with --rollback (Task 3, round 16): take over a transaction whose record is lost or out of reach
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
  try {
    if (opts.adopt && !opts.rollback) {
      io.err(line('izzy-ds apply: --adopt goes only with --rollback (apply --rollback --adopt)'));
      return 2;
    }
    const root = await applyRoot(io);
    const pkg = deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot }; // the printed commands' version (tests)
    if (opts.rollback) {
      const restored = opts.adopt ? await adoptPending(root, io.env, { note, ...pkg }) : await rollbackPending(root, io.env, { note, ...pkg });
      io.out(line(`izzy-ds apply --rollback: restored ${plural(restored.length, 'file')}`));
      for (const p of restored) io.out(line(`  ${p}`));
      return 0;
    }

    // the transaction gate first (Task 3, round 14, row 2): another run's pending transaction, and what this run may write,
    // are decided before consent and before anything is made, the per-user folder included
    await assertApplyMayStart(root, io.env);
    let plan: Plan | null = null;
    try {
      plan = await readPlan(root);
    } catch (e) {
      if (!(e instanceof PlanError && e.code === 'missing')) throw e; // applyPlan says what a missing plan means
    }
    let consented = opts.yes === true;
    // a plan with conflicts is refused by applyPlan whatever the answer, so nobody is asked about it
    if (plan !== null && plan.conflicts.length === 0) {
      const confirm = deps.confirm ?? terminalConfirm();
      const needed = await applyConfirmation(root, plan, { isTTY: confirm.isTTY, yes: consented }, io.env);
      if (needed.kind === 'refuse') {
        io.err(line(`izzy-ds apply: ${needed.message}`));
        return needed.exitCode;
      }
      if (needed.kind === 'ask') {
        io.out(await renderPlanDiff(root, plan)); // re-rendered from the plan, never read from plan.diff
        const runs = plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command.join(' ')] : []));
        // what run steps execute besides the command itself (the tool-trust ruling, review I-2)
        if (runs.length > 0) io.out(line(`this plan runs ${runs.join(', ')}; ${RUNS_EXECUTE}`));
        const answer = await confirm.confirm(needed.prompt);
        if (answer.trim() !== needed.answer) {
          io.err(line(`izzy-ds apply: not applied (the answer wasn't ${needed.answer})`));
          return 1;
        }
        consented = true;
      } else if (!(await underway(root, plan.digest))) {
        // no prompt (an unmarked plan, or --yes): what the developer read is plan.diff, which must be this plan's (Codex
        // review A1-1, A2-3, A4-1); a resumed or already applied plan was read before its apply began
        await assertDiffOfPlan(root, plan, deps.pkgRoot);
      }
    }

    const result = await applyPlan(root, {
      confirmedDigest: plan?.digest ?? '',
      consented,
      env: io.env,
      today: () => io.today(),
      ...(deps.runner ? { runner: deps.runner } : {}),
      ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}),
      note,
    });
    if (result.status === 'nothing-to-apply') io.out(line('izzy-ds apply: nothing to apply'));
    else if (result.status === 'already-applied') io.out(line('izzy-ds apply: this plan is already applied'));
    else {
      io.out(line(`izzy-ds apply: applied ${plural(result.applied, 'step')}`));
      for (const n of result.next) io.out(line(n));
    }
    return 0;
  } catch (e) {
    if (e instanceof ApplyError) {
      io.err(line(`izzy-ds apply: ${e.message}`));
      return 2;
    }
    if (e instanceof PlanError || e instanceof OwnershipError || e instanceof UnsafePathError || e instanceof ConfigError || e instanceof GitError) {
      io.err(line(`izzy-ds apply: ${e.message}`));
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
    .option('--adopt', "with --rollback: take over an interrupted apply whose record is lost or out of reach, then roll it back")
    .exitOverride(exitCodeTwo)
    .action(async (opts: ApplyCliOptions, command: Command) => {
      process.exitCode = await applyCommand(opts, processIO((command.optsWithGlobals() as { root?: string }).root));
    });
}
