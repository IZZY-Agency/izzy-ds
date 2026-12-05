// `izzy-ds remove` (spec §9.5, Plan 3 Task 16): plans removing izzy-ds from this repository. Like every planning command
// it writes only .izzy-ds/plan.json and .izzy-ds/plan.diff (writePlan records the digest for this user first). It then
// prints the plan diff in full, every removed line included, re-rendered from the finalised plan (renderPlanDiff), never
// read from plan.diff on disk: for files outside every protected set, the diff is the only place a deletion the kit
// didn't cause can show. Applying it needs confirmation (`izzy-ds apply` asks for the word remove, or --yes).
// Exit codes: 0 planned, 1 planned with conflicts (apply refuses it until they are resolved), 2 any error.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { CONFIG_PATH, ConfigError } from '../../core/config.js';
import { UnsafePathError } from '../../core/safe-fs.js';
import { printedCli, shellElsewhere } from '../../lifecycle/package.js';
import { printingFrom } from '../../lifecycle/plan/apply.js';
import { renderPlanDiff } from '../../lifecycle/plan/diff.js';
import { MANIFEST_PATH } from '../../lifecycle/plan/manifest.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { writePlan } from '../../lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError } from '../../lifecycle/plan/types.js';
import { planRemove } from '../../lifecycle/remove.js';
import { printedWord } from '../../lifecycle/shell.js';
import { exitCodeTwo, line, planningTime, plural, processIO, type CommandIO } from '../command-io.js';
import { projectRoot } from '../project-root.js';

export type RemoveCliOptions = Record<string, never>;
export interface RemoveDeps {
  pkgRoot?: string; // tests
}

export async function removeCommand(_opts: RemoveCliOptions, io: CommandIO, deps: RemoveDeps = {}): Promise<0 | 1 | 2> {
  return printingFrom(io.root, () => removeBody(io, deps));
}

async function removeBody(io: CommandIO, deps: RemoveDeps): Promise<0 | 1 | 2> {
  try {
    const root = io.findRoot ? await io.findRoot() : io.root;
    const pkg = deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot };
    const plan = await planRemove(root, { createdAt: planningTime(io) }, { ...pkg, env: io.env });
    await writePlan(root, plan, io.env, { cwd: io.root, ...pkg });
    const elsewhere = await shellElsewhere(root, io.root);
    const realRoot = elsewhere ? await realpath(root).catch(() => path.resolve(root)) : null;
    const shown = (rel: string) => (realRoot === null ? rel : path.join(realRoot, ...rel.split('/')));
    io.out(line(`izzy-ds remove: planned ${plural(plan.steps.length, 'step')} in ${shown(PLAN_PATH)} (the diff is in ${shown(PLAN_DIFF_PATH)}); every line it removes is below`));
    io.out(await renderPlanDiff(root, plan));
    for (const n of plan.notes) io.out(line(`note: ${n}`));
    if (plan.conflicts.length > 0) {
      io.out(line(`izzy-ds remove: ${plural(plan.conflicts.length, 'conflict')}; apply refuses this plan until they are resolved:`));
      for (const c of plan.conflicts) io.out(line(`  ${c.path}: ${c.reason}`));
      return 1;
    }
    const cli = await printedCli(root, plan.packageDir, deps.pkgRoot, io.root);
    io.out(line(`next: read the diff, then run ${cli} apply --plan ${printedWord(plan.digest)} in a terminal and type remove (or pass --yes)`));
    return 0;
  } catch (e) {
    if (e instanceof PlanError || e instanceof OwnershipError || e instanceof UnsafePathError || e instanceof ConfigError) {
      io.err(line(`izzy-ds remove: ${e.message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('remove')
    .description('plan removing izzy-ds: undo its edits, delete its files and empty its blocks (writes only .izzy-ds/plan.json and plan.diff)')
    .exitOverride(exitCodeTwo)
    .action(async (_opts: RemoveCliOptions, command: Command) => {
      const rootOption = (command.optsWithGlobals() as { root?: string }).root;
      // R12: a checkout wire set up before its config exists is found by its manifest, inside the same git boundary
      const io = { ...processIO(rootOption), findRoot: () => projectRoot(process.cwd(), rootOption, [CONFIG_PATH, MANIFEST_PATH]) };
      process.exitCode = await removeCommand({}, io);
    });
}
