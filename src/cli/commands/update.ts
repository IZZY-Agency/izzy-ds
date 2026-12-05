// `izzy-ds update` (spec §9.5, Plan 3 Task 14): plans bringing the kit's own files and the izzy-ds pin to the installed
// izzy-ds (the version this command runs as). Like every planning command it writes only .izzy-ds/plan.json and
// .izzy-ds/plan.diff, after recording the plan's digest in this user's per-user record (writePlan), so `izzy-ds apply`
// applies only a plan this user made here. A step that would replace text the kit can't vouch for is marked
// needs-confirmation: its diff is printed here, and apply asks before it applies (or refuses without a terminal and
// --yes). Exit codes: 0 planned (or up to date), 1 planned with conflicts, 2 any error: no setup, an older izzy-ds.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { adapters as registeredAdapters } from '../../adapters/index.js';
import { GitError } from '../../check/git.js';
import type { Adapter } from '../../core/adapter.js';
import { ConfigError } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import { printedCli, printedSteps, printedTexts, shellElsewhere } from '../../lifecycle/package.js';
import { printingFrom } from '../../lifecycle/plan/apply.js';
import { changedSincePlanned, renderPlanDiff } from '../../lifecycle/plan/diff.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { writePlan } from '../../lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type ApplyStep, type Plan } from '../../lifecycle/plan/types.js';
import { printedWord } from '../../lifecycle/shell.js';
import { planUpdate } from '../../lifecycle/update.js';
import { exitCodeTwo, line, planningTime, plural, processIO, type CommandIO } from '../command-io.js';

export type UpdateCliOptions = Record<string, never>;
export interface UpdateDeps {
  adapters?: readonly Adapter[];
  pkgRoot?: string; // tests
}

const marked = (s: ApplyStep) => s.kind !== 'run' && s.kind !== 'delete' && 'confirm' in s && s.confirm === 'needs-confirmation';

/** What the preview replays (review 1 U07): every step on a path with a step apply asks about, in plan order, so an
 * earlier unmarked edit of that file stays in what the asked one is shown against. */
export function previewSteps(steps: readonly ApplyStep[]): ApplyStep[] {
  const asked = new Set(steps.flatMap((s) => (marked(s) && 'path' in s ? [s.path] : [])));
  return steps.filter((s) => 'path' in s && asked.has(s.path));
}

// What the reader is told (sync's form): the steps, the notes, the conflicts, then the pinned apply of this plan.
// `text`: a stored note or conflict reason as the reader's shell runs the commands it names (printedTexts, review 1 U10)
function summary(plan: Plan, text: (s: string) => string, cli?: { printed: string; next: string[]; root: string | null }): string[] {
  const shown = (rel: string) => (cli?.root == null ? rel : path.join(cli.root, ...rel.split('/')));
  const out: string[] = [];
  if (plan.steps.length === 0 && plan.conflicts.length === 0) {
    out.push(`izzy-ds update: the kit files and the izzy-ds pin match izzy-ds ${plan.kitVersion}; nothing to apply`);
    for (const n of plan.notes) out.push(`  note: ${text(n)}`);
    return out;
  }
  out.push(`izzy-ds update: planned ${plural(plan.steps.length, 'step')} to izzy-ds ${plan.kitVersion} in ${shown(PLAN_PATH)} (the diff is in ${shown(PLAN_DIFF_PATH)})`);
  for (const s of plan.steps) {
    if (s.kind === 'run') out.push(`  run ${s.command.join(' ')}`);
    else if (s.kind === 'set-platform-config') out.push(`  set-platform-config ${s.platform}`);
    else out.push(`  ${s.kind} ${s.path}${marked(s) ? ' (apply asks first)' : ''}`);
  }
  for (const n of plan.notes) out.push(`  note: ${text(n)}`);
  if (plan.conflicts.length > 0) {
    out.push(`izzy-ds update: ${plural(plan.conflicts.length, 'conflict')}; apply refuses this plan until they are resolved:`);
    for (const c of plan.conflicts) out.push(`  ${c.path}: ${text(c.reason)}`);
    return out;
  }
  const next = cli?.next ?? plan.next;
  if (cli?.root != null && next.some((n, i) => n === plan.next[i])) out.push(`izzy-ds update: run the other next steps in ${cli.root}`);
  for (const n of next) out.push(`next: ${n}`);
  // the apply names the plan the developer reviews (Codex re-check R4-1): a plan another planning run writes meanwhile is refused
  if (cli !== undefined) out.push(`next: ${cli.printed} apply --plan ${printedWord(plan.digest)}`);
  return out;
}

export async function updateCommand(_opts: UpdateCliOptions, io: CommandIO, deps: UpdateDeps = {}): Promise<0 | 1 | 2> {
  // io.root is the shell's folder (processIO): every way out the engine prints names the root it needs from there (A2-11)
  return printingFrom(io.root, () => updateBody(io, deps));
}
async function updateBody(io: CommandIO, deps: UpdateDeps): Promise<0 | 1 | 2> {
  try {
    const root = io.findRoot ? await io.findRoot() : io.root;
    const pkg = deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot };
    const plan = await planUpdate(root, { createdAt: planningTime(io) }, { adapters: deps.adapters ?? registeredAdapters, ...pkg, env: io.env });
    // nothing to apply: no plan is written, so a pending one stays as it is (sync's and init's rule)
    const text = await printedTexts(root, plan.packageDir, deps.pkgRoot, io.root);
    if (plan.steps.length === 0 && plan.conflicts.length === 0) {
      for (const l of summary(plan, text)) io.out(line(l));
      return 0;
    }
    await writePlan(root, plan, io.env, { cwd: io.root, ...pkg });
    const cli = {
      printed: await printedCli(root, plan.packageDir, deps.pkgRoot, io.root),
      next: await printedSteps(plan.next, root, plan.packageDir, deps.pkgRoot, io.root),
      root: (await shellElsewhere(root, io.root)) ? await realpath(root).catch(() => path.resolve(root)) : null,
    };
    // the steps apply asks about: their diff, re-rendered from the finalised plan restricted to their files
    const asks = previewSteps(plan.steps);
    if (asks.length > 0 && plan.conflicts.length === 0) {
      io.out(line(`izzy-ds update: apply asks before it replaces text the kit can't vouch for; review this diff:`));
      io.out(await renderPlanDiff(root, { ...plan, steps: asks }));
      for (const n of await changedSincePlanned(root, plan, asks)) io.out(line(n));
    }
    for (const l of summary(plan, text, cli)) io.out(line(l));
    return plan.conflicts.length > 0 ? 1 : 0;
  } catch (e) {
    if (e instanceof PlanError || e instanceof OwnershipError || e instanceof UnsafePathError || e instanceof ConfigError || e instanceof GitError) {
      io.err(line(`izzy-ds update: ${e.message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('update')
    .description('plan bringing the kit files and the izzy-ds pin to the installed izzy-ds (writes only .izzy-ds/plan.json and plan.diff)')
    .exitOverride(exitCodeTwo)
    .action(async (_opts: UpdateCliOptions, command: Command) => {
      const io = processIO((command.optsWithGlobals() as { root?: string }).root);
      process.exitCode = await updateCommand({}, io);
    });
}
