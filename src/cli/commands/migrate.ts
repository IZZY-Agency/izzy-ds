// `izzy-ds migrate` (spec §9, Plan 3 Task 15): plans moving the schema-bearing files (.izzy-ds/config.json and the repo's
// own specs) to the formats this izzy-ds reads. Like every planning command it writes only .izzy-ds/plan.json and
// .izzy-ds/plan.diff, after recording the plan's digest in this user's per-user record (writePlan, Task 2 round 8b), so
// `izzy-ds apply` applies only a plan this user made here. A repository already at the current formats gets no plan.
// Exit codes: 0 planned or nothing to migrate, 1 planned with conflicts, 2 any error (a file made by a newer izzy-ds, a
// format no migration leads from, a bad config).
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { ConfigError } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import { CURRENT_FORMATS, planMigrate, type Migration } from '../../lifecycle/migrate.js';
import { printedCli, shellElsewhere } from '../../lifecycle/package.js';
import { printingFrom } from '../../lifecycle/plan/apply.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { writePlan } from '../../lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from '../../lifecycle/plan/types.js';
import { printedWord } from '../../lifecycle/shell.js';
import { exitCodeTwo, line, planningTime, plural, processIO, type CommandIO } from '../command-io.js';
import { printedTexts } from './init.js';

export interface MigrateDeps {
  pkgRoot?: string;
  migrations?: Migration[]; // test seam: test-only migrations (the real command uses MIGRATIONS)
  current?: { config: number; spec: number }; // test seam: the formats those migrations lead to (default CURRENT_FORMATS)
}

// `cli`: the izzy-ds command this repository runs, as the shell reading it runs it (printedCli); `root` set when the plan
// files are named by their absolute paths (the shell is elsewhere). A plan's `izzy-ds build` step is printed in that form.
function summary(plan: Plan, cli: { printed: string; root: string | null }): string[] {
  const shown = (rel: string) => (cli.root === null ? rel : path.join(cli.root, ...rel.split('/')));
  const out = [`izzy-ds migrate: planned ${plural(plan.steps.length, 'step')} in ${shown(PLAN_PATH)} (the diff is in ${shown(PLAN_DIFF_PATH)})`];
  for (const s of plan.steps) {
    if (s.kind === 'run') out.push(`  run ${[cli.printed, ...s.command.slice(1)].join(' ')}`);
    else if (s.kind === 'set-platform-config') out.push(`  set-platform-config ${s.platform}`);
    else out.push(`  ${s.kind} ${s.path}`);
  }
  for (const n of plan.notes) out.push(`  note: ${n}`);
  if (plan.conflicts.length > 0) {
    out.push(`izzy-ds migrate: ${plural(plan.conflicts.length, 'conflict')}; apply refuses this plan until they are resolved:`);
    for (const c of plan.conflicts) out.push(`  ${c.path}: ${c.reason}`);
    return out;
  }
  out.push(`next: ${cli.printed} apply --plan ${printedWord(plan.digest)}`);
  return out;
}

export async function migrateCommand(_opts: Record<string, never>, io: CommandIO, deps: MigrateDeps = {}): Promise<0 | 1 | 2> {
  // io.root is the shell's folder (processIO): every way out the engine prints names the root it needs from there
  return printingFrom(io.root, () => migrateBody(io, deps));
}
async function migrateBody(io: CommandIO, deps: MigrateDeps): Promise<0 | 1 | 2> {
  let root = io.root;
  try {
    root = io.findRoot ? await io.findRoot() : io.root;
    const current = deps.current ?? CURRENT_FORMATS;
    const plan = await planMigrate(
      root,
      { createdAt: planningTime(io), ...(deps.migrations === undefined ? {} : { migrations: deps.migrations }), current },
      { ...(deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot }), env: io.env },
    );
    // nothing to migrate: no plan is written, so a pending one (init's, say) stays as it is, as sync and init do
    if (plan.steps.length === 0 && plan.conflicts.length === 0) {
      io.out(
        line(
          `izzy-ds migrate: every schema-bearing file is at the format this izzy-ds reads (.izzy-ds/config.json version ${current.config}, izzy-ds/component@${current.spec}, izzy-ds/pattern@${current.spec}); nothing to apply`,
        ),
      );
      return 0;
    }
    await writePlan(root, plan, io.env, { cwd: io.root, ...(deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot }) });
    const cli = {
      printed: await printedCli(root, plan.packageDir, deps.pkgRoot, io.root),
      root: (await shellElsewhere(root, io.root)) ? await realpath(root).catch(() => path.resolve(root)) : null,
    };
    const reasons = await printedTexts(plan.conflicts.map((c) => c.reason), root, undefined, deps.pkgRoot, io.root);
    for (const l of summary({ ...plan, conflicts: plan.conflicts.map((c, i) => ({ ...c, reason: reasons[i]! })) }, cli)) io.out(line(l));
    return plan.conflicts.length > 0 ? 1 : 0;
  } catch (e) {
    if (e instanceof PlanError || e instanceof OwnershipError || e instanceof UnsafePathError || e instanceof ConfigError) {
      // review 1 M01: a command in a refusal (the finalizer's `run <cli> build`, say) as the reader's shell runs it, naming
      // the root when that shell is elsewhere (init's printedTexts, as init and adopt print theirs)
      const [message] = e instanceof PlanError ? await printedTexts([e.message], root, undefined, deps.pkgRoot, io.root) : [e.message];
      io.err(line(`izzy-ds migrate: ${message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('migrate')
    .description('plan migrating the config and specs to the formats this izzy-ds reads (writes only .izzy-ds/plan.json and plan.diff)')
    .exitOverride(exitCodeTwo)
    .action(async (_opts: Record<string, never>, command: Command) => {
      const io = processIO((command.optsWithGlobals() as { root?: string }).root);
      process.exitCode = await migrateCommand({}, io);
    });
}
