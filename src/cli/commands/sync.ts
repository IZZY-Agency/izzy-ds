// `izzy-ds sync` (spec §9.4, Plan 3 Task 9): plans mirroring the pinned home's verified artifact into this consumer,
// and with --ref re-pinning it to another tag of the same home. Like every planning command it writes only
// .izzy-ds/plan.json and .izzy-ds/plan.diff, after recording the plan's digest in this user's per-user record
// (recordPlan, Task 2 round 8), so `izzy-ds apply` applies only a plan this user made here. Exit codes: 0 planned,
// 1 planned with conflicts (apply refuses it until they are resolved), 2 any error: a refused home, a bad pin or config.
import { realpath } from 'node:fs/promises';
import type { Command } from 'commander';
import { GitError } from '../../check/git.js';
import { ConfigError } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import type { GitRunner } from '../../lifecycle/home/git.js';
import { planSync } from '../../lifecycle/home/sync.js';
import path from 'node:path';
import { printedCli, printedSteps, shellElsewhere } from '../../lifecycle/package.js';
import { printedWord } from '../../lifecycle/shell.js';
import { printingFrom } from '../../lifecycle/plan/apply.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { writePlan } from '../../lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from '../../lifecycle/plan/types.js';
import { exitCodeTwo, line, planningTime, plural, processIO, type CommandIO } from '../command-io.js';
import { printedTexts } from './init.js';

export interface SyncCliOptions {
  ref?: string;
}
export interface SyncDeps {
  git?: GitRunner;
  pkgRoot?: string;
}


// `cli`: the izzy-ds command this consumer runs, as the shell reading it runs it (package.ts printedCli: from another folder
// than the root, `<izzy-ds> --root <root>`, the form init and apply's ways out print too; A1-9, A4-4), with `next`,
// plan.next in that form (printedSteps); `root` set when the plan files are named by their absolute paths (the same case).
// sync names the apply itself, as init does (Plan.next is what to do after the plan is applied). A plan with nothing to
// apply names no command, so it needs none.
function summary(plan: Plan, cli?: { printed: string; next: string[]; root: string | null }): string[] {
  const shown = (rel: string) => (cli?.root == null ? rel : path.join(cli.root, ...rel.split('/')));
  const out: string[] = [];
  if (plan.steps.length === 0 && plan.conflicts.length === 0) {
    out.push('izzy-ds sync: the mounted home already matches the pin; nothing to apply');
    for (const n of plan.notes) out.push(`  ${n}`);
    return out;
  }
  out.push(`izzy-ds sync: planned ${plural(plan.steps.length, 'step')} in ${shown(PLAN_PATH)} (the diff is in ${shown(PLAN_DIFF_PATH)})`);
  for (const s of plan.steps) {
    if (s.kind === 'run') out.push(`  run ${s.command.join(' ')}`);
    else if (s.kind === 'set-platform-config') out.push(`  set-platform-config ${s.platform}`);
    else out.push(`  ${s.kind} ${s.path}${'confirm' in s && s.confirm === 'needs-confirmation' ? ' (apply asks first)' : ''}`);
  }
  for (const n of plan.notes) out.push(`  note: ${n}`);
  if (plan.conflicts.length > 0) {
    out.push(`izzy-ds sync: ${plural(plan.conflicts.length, 'conflict')}; apply refuses this plan until they are resolved:`);
    for (const c of plan.conflicts) out.push(`  ${c.path}: ${c.reason}`);
    return out;
  }
  // the apply names the plan the developer reviews (Codex re-check R4-1): a plan another sync writes meanwhile is refused
  if (cli !== undefined) out.push(`next: ${cli.printed} apply --plan ${printedWord(plan.digest)}`);
  const next = cli?.next ?? plan.next;
  if (cli?.root != null && next.some((n, i) => n === plan.next[i])) out.push(`izzy-ds sync: run the other next steps in ${cli.root}`);
  for (const n of next) out.push(`next: ${n}`);
  return out;
}

export async function syncCommand(opts: SyncCliOptions, io: CommandIO, deps: SyncDeps = {}): Promise<0 | 1 | 2> {
  // io.root is the shell's folder (processIO): every way out the engine prints names the root it needs from there (A2-11)
  return printingFrom(io.root, () => syncBody(opts, io, deps));
}
async function syncBody(opts: SyncCliOptions, io: CommandIO, deps: SyncDeps): Promise<0 | 1 | 2> {
  let root = io.root;
  try {
    root = io.findRoot ? await io.findRoot() : io.root;
    // the same environment for the planning gates (finalizePlan) as for the record: one per-user folder
    const plan = await planSync(root, { ...(opts.ref === undefined ? {} : { ref: opts.ref }), createdAt: planningTime(io) }, { ...deps, env: io.env });
    // nothing to apply: no plan is written, so a pending one (init's, say) stays as it is (PR #21 review), as init does
    if (plan.steps.length === 0 && plan.conflicts.length === 0) {
      for (const l of summary(plan)) io.out(line(l));
      return 0;
    }
    // the digest is recorded before plan.json is written: a stop part way through writing it leaves a temp name the
    // sweep derives from the recorded digest (Task 3, round 8b)
    // writePlan records the digest once both destinations are checked (review D03)
    await writePlan(root, plan, io.env, { cwd: io.root, ...(deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot }) }); // R4-4: its refusals as the shell runs them; under the apply lock, the journal and every base digest checked again (A1-1, A1-5)
    const cli = {
      printed: await printedCli(root, plan.packageDir, deps.pkgRoot, io.root),
      next: await printedSteps(plan.next, root, plan.packageDir, deps.pkgRoot, io.root),
      root: (await shellElsewhere(root, io.root)) ? await realpath(root).catch(() => path.resolve(root)) : null,
    };
    for (const l of summary(plan, cli)) io.out(line(l));
    return plan.conflicts.length > 0 ? 1 : 0;
  } catch (e) {
    if (e instanceof PlanError || e instanceof OwnershipError || e instanceof UnsafePathError || e instanceof ConfigError || e instanceof GitError) {
      // issue #71: a command in a refusal as the reader's shell runs it, naming the root when that shell is elsewhere, as
      // migrate prints its own
      const [message] = e instanceof PlanError ? await printedTexts([e.message], root, undefined, deps.pkgRoot, io.root) : [e.message];
      io.err(line(`izzy-ds sync: ${message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('sync')
    .description("plan mirroring the pinned home's verified artifact into this consumer (writes only .izzy-ds/plan.json and plan.diff)")
    .option('--ref <tag>', 'pin another tag of the same home (its commit and artifact digest are taken from the fetch)')
    .exitOverride(exitCodeTwo)
    .action(async (opts: SyncCliOptions, command: Command) => {
      const io = processIO((command.optsWithGlobals() as { root?: string }).root);
      process.exitCode = await syncCommand(opts, io);
    });
}
