// Test-only helpers for the apply tests; every repo, plan, file and command built with them is a test input. Each
// fixture keeps the per-user records (plan record, pending record, apply lock) under its own XDG_CONFIG_HOME.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ApplyOptions } from '../../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../../src/lifecycle/plan/run.js';
import type { PackageManager } from '../../../src/core/seams.js';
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
// A test-input npm lockfile in every fixture: the plans here run `npm install` as the plan's package manager, and the apply
// checks the lockfile detection chose right before the install starts (Codex review A3-1). A test may override or drop it.
export const FIXTURE_LOCKFILE = '{ "lockfileVersion": 3 }\n';
export async function makeFixture(files: Record<string, string> = {}): Promise<Fixture> {
  const root = await makeRepo({ 'package-lock.json': FIXTURE_LOCKFILE, ...files });
  const home = tempDir('izzy-ds-user-');
  return { root, home, env: { XDG_CONFIG_HOME: path.join(home, 'config') } };
}
export async function dropFixture(f: Fixture): Promise<void> {
  await removeRepo(f.root);
  await rm(f.home, { recursive: true, force: true });
}

// finalizePlan, recordPlan and writePlan: what a planning command does (the digest recorded first, round 8b).
// A planning command plans an install only over a lockfile it detected (detect.ts), and the apply checks it again before the
// install (A3-1): a draft naming a package manager gets that manager's test-input lockfile in its packageDir when it has none.
const LOCKFILES: Record<PackageManager, string> = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', 'yarn-classic': 'yarn.lock', 'yarn-berry': 'yarn.lock' };
export async function withLockfile(root: string, pm: PackageManager, packageDir = '.'): Promise<void> {
  const file = path.join(root, ...(packageDir === '.' ? [] : packageDir.split('/')), LOCKFILES[pm]);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, pm === 'npm' ? FIXTURE_LOCKFILE : '# test input\n', { flag: 'wx' }).catch((e: unknown) => {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  });
}
// It also names that lockfile in the draft's `reads`, as wire and setup do (`reads: [lockfile]`), when the draft sets none:
// apply hands the plan's lockfile to every install launch (Codex re-check 3, S1-1), and refuses an install whose plan names
// none. A draft with its own `reads` keeps them.
/** `d` with its package manager's lockfile in packageDir named in `reads`, as wire and setup name it, unless `d` sets reads. */
export function withPlannedReads(d: PlanDraft): PlanDraft {
  if (d.packageManager == null || d.reads !== undefined || !(d.steps ?? []).some((s) => s.kind === 'run')) return d;
  const dir = d.packageDir ?? '.';
  return { ...d, reads: [dir === '.' ? LOCKFILES[d.packageManager] : `${dir}/${LOCKFILES[d.packageManager]}`] };
}
export async function planned(f: Fixture, d: PlanDraft): Promise<Plan> {
  if (d.packageManager != null && (d.steps ?? []).some((s) => s.kind === 'run')) await withLockfile(f.root, d.packageManager, d.packageDir ?? '.');
  d = withPlannedReads(d);
  const plan = await finalizePlan(f.root, d, undefined, f.env);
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

// The stopAt sessions whose hooks are installed: releaseStops ends them (Task 3, round 11, row 7).
interface StopSession {
  released: boolean;
  release: () => Promise<void>;
}
const sessions = new Set<StopSession>();

/**
 * Runs `run` and, at its `stopAt.n`-th disk-changing call inside `scope` (before the call, or right `after` it), stops
 * it forever: nothing after that point ever runs, and the disk stays as that point left it, as after a kill. With no
 * `stopAt` it only counts the calls, and how many of them reject (`rejected`): a stop right after a call that rejects
 * never happens (the stop comes once the call resolves), so a sweep stops at 2 × ops − rejected points (round 6, row 4).
 * `refused`: the error of the call to stop after, when it rejected; `end`: how a run that was not stopped ended.
 * `match` narrows which calls count. Only the handles of `open` calls inside `scope` are the run's own, closed when it
 * ends: a handle another test opened meanwhile is never touched (round 11, row 7).
 */
export async function stopAt(
  scope: readonly string[],
  at: { n: number; after: boolean } | null,
  run: () => Promise<unknown>,
  match: (op: DiskOp, args: readonly string[]) => boolean = () => true,
): Promise<{ stopped: boolean; ops: number; rejected: number; refused?: unknown; end?: { value: unknown } | { error: unknown } }> {
  const fsp = (await import('node:fs')).promises as unknown as Record<DiskOp, (...a: unknown[]) => Promise<unknown>>;
  const { syncBuiltinESMExports } = await import('node:module');
  const saved = new Map<DiskOp, (...a: unknown[]) => Promise<unknown>>();
  const state: { count: number; done: boolean; rejected: number; refused?: unknown } = { count: 0, done: false, rejected: 0 };
  // every FileHandle a hooked `open` inside the scope returned: the stopped run never closes its own, so its end does
  // (round 3, row 10)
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
      if (!inScope) return real(...args);
      if (state.done || !match(op, strings)) return real(...args).then(track);
      state.count += 1;
      if (at === null || state.count !== at.n) {
        return real(...args).then(track, (e: unknown) => {
          state.rejected += 1;
          throw e;
        });
      }
      state.done = true;
      if (at.after) {
        try {
          track(await real(...args));
        } catch (e) {
          state.refused = e;
          throw e;
        }
      }
      signal();
      return new Promise(() => undefined);
    };
  }
  syncBuiltinESMExports();
  // the hooks out and the run's handles closed, once: by its end, or by releaseStops after a test timed out
  const session: StopSession = {
    released: false,
    release: async () => {
      if (session.released) return;
      session.released = true;
      sessions.delete(session);
      state.done = true; // a run still going calls through unhooked
      for (const [op, real] of saved) fsp[op] = real;
      syncBuiltinESMExports();
      for (const h of handles) if (h.fd >= 0) await h.close().catch(() => undefined);
    },
  };
  sessions.add(session);
  try {
    const outcome = await Promise.race([run().then((value) => ({ value }), (error: unknown) => ({ error })), stopped]);
    const { count: ops, rejected } = state;
    return { stopped: outcome === 'stopped', ops, rejected, ...('refused' in state ? { refused: state.refused } : {}), ...(outcome === 'stopped' ? {} : { end: outcome }) };
  } finally {
    await session.release();
  }
}

/** Ends every stopAt session still hooked (a test that timed out mid-run): its hooks out, its handles closed. */
export async function releaseStops(): Promise<void> {
  for (const session of [...sessions].reverse()) await session.release(); // the last hooked first: each restores what it found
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
