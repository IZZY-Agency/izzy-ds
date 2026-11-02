// Test-only helpers for the apply tests; every repo, plan, file and command built with them is a test input. Each
// fixture keeps the per-user records (plan record, pending record, apply lock) under its own XDG_CONFIG_HOME.
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { ApplyOptions } from '../../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../../src/lifecycle/plan/run.js';
import type { ApplyStep, Plan, PlanDraft } from '../../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo } from '../../support/repo.js';
import { tempDir } from '../../helpers/temp.js';

export const TODAY = '2026-10-30';

export const draft = (command: PlanDraft['command'], steps: ApplyStep[], over: Partial<PlanDraft> = {}): PlanDraft => ({
  command,
  phase: 'test',
  createdAt: TODAY,
  steps,
  ...over,
});

export interface FakeRunner {
  calls: string[][];
  runner: CommandRunner;
}
export function fakeRunner(code: (argv: string[], n: number) => number | Promise<number> = () => 0): FakeRunner {
  const calls: string[][] = [];
  return {
    calls,
    runner: async (argv) => {
      calls.push(argv);
      return { code: await code(argv, calls.length), stderr: '' };
    },
  };
}

export interface Fixture {
  root: string;
  home: string;
  env: NodeJS.ProcessEnv;
}
export async function makeFixture(files: Record<string, string> = {}): Promise<Fixture> {
  const root = await makeRepo(files);
  const home = tempDir('izzy-ds-user-');
  return { root, home, env: { XDG_CONFIG_HOME: path.join(home, 'config') } };
}
export async function dropFixture(f: Fixture): Promise<void> {
  await removeRepo(f.root);
  await rm(f.home, { recursive: true, force: true });
}

// finalizePlan, recordPlan and writePlan: what a planning command does (the digest recorded first, round 8b).
export async function planned(f: Fixture, d: PlanDraft): Promise<Plan> {
  const plan = await finalizePlan(f.root, d, undefined);
  await recordPlan(f.root, plan, f.env);
  await writePlan(f.root, plan);
  return plan;
}

export const applyOpts = (f: Fixture, plan: Plan, over: Partial<ApplyOptions> = {}): ApplyOptions => ({
  confirmedDigest: plan.digest,
  consented: false,
  env: f.env,
  today: () => TODAY,
  runner: fakeRunner().runner,
  ...over,
});

// ---- killing a run at one point (Task 3, round 2) ------------------------------------------------------------------

// Every node:fs/promises call izzy-ds makes that changes the disk. A FileHandle's own writes happen between `open` and
// the `rename` that follows, so a stop after `open` is a kill mid-write.
const DISK_OPS = ['open', 'rename', 'unlink', 'mkdir', 'rm', 'rmdir', 'chmod'] as const;
type DiskOp = (typeof DISK_OPS)[number];

/**
 * Runs `run` and, at its `stopAt.n`-th disk-changing call inside `scope` (before the call, or right `after` it), stops
 * it forever: nothing after that point ever runs, and the disk stays as that point left it, as after a kill. With no
 * `stopAt` it only counts the calls, and how many of them reject (`rejected`): a stop right after a call that rejects
 * never happens (the stop comes once the call resolves), so a sweep stops at 2 × ops − rejected points (round 6, row 4).
 * `match` narrows which calls count.
 */
export async function stopAt(
  scope: readonly string[],
  at: { n: number; after: boolean } | null,
  run: () => Promise<unknown>,
  match: (op: DiskOp, args: readonly string[]) => boolean = () => true,
): Promise<{ stopped: boolean; ops: number; rejected: number }> {
  const fsp = (await import('node:fs')).promises as unknown as Record<DiskOp, (...a: unknown[]) => Promise<unknown>>;
  const { syncBuiltinESMExports } = await import('node:module');
  const saved = new Map<DiskOp, (...a: unknown[]) => Promise<unknown>>();
  const state = { count: 0, done: false, rejected: 0 };
  // every FileHandle a hooked `open` returned: the stopped run never closes its own, so `finally` does (round 3, row 10)
  const handles: { fd: number; close(): Promise<void> }[] = [];
  const track = (result: unknown) => {
    if (result !== null && typeof result === 'object' && 'fd' in result && 'close' in result) handles.push(result as (typeof handles)[number]);
    return result;
  };
  let signal!: () => void;
  const stopped = new Promise<'stopped'>((r) => (signal = () => r('stopped')));
  for (const op of DISK_OPS) {
    const real = fsp[op];
    saved.set(op, real);
    fsp[op] = async (...args: unknown[]) => {
      const strings = args.filter((a): a is string => typeof a === 'string');
      const inScope = strings.length > 0 && scope.some((s) => strings[0]!.startsWith(s));
      if (state.done || !inScope || !match(op, strings)) return real(...args).then(track);
      state.count += 1;
      if (at === null || state.count !== at.n) {
        return real(...args).then(track, (e: unknown) => {
          state.rejected += 1;
          throw e;
        });
      }
      state.done = true;
      if (at.after) track(await real(...args));
      signal();
      return new Promise(() => undefined);
    };
  }
  syncBuiltinESMExports();
  try {
    const outcome = await Promise.race([run().then(() => 'finished', () => 'finished'), stopped]);
    return { stopped: outcome === 'stopped', ops: state.count, rejected: state.rejected };
  } finally {
    for (const [op, real] of saved) fsp[op] = real;
    syncBuiltinESMExports();
    for (const h of handles) if (h.fd >= 0) await h.close().catch(() => undefined);
  }
}

/** Makes this process's own pid read as gone to `process.kill(pid, 0)`, as a killed run's is; returns the undo. */
export function selfReadsAsDead(): () => void {
  const real = process.kill.bind(process);
  process.kill = ((pid: number, signal?: string | number) => {
    if (pid === process.pid && signal === 0) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    return real(pid, signal);
  }) as typeof process.kill;
  return () => {
    process.kill = real as typeof process.kill;
  };
}
