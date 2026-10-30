// Test-only helpers for the apply tests; every repo, plan, file and command built with them is a test input. Each
// fixture keeps the per-user records (plan record, pending record, apply lock) under its own XDG_CONFIG_HOME.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ApplyOptions } from '../../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../../src/lifecycle/plan/run.js';
import type { ApplyStep, Plan, PlanDraft } from '../../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo } from '../../support/repo.js';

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
  const home = await mkdtemp(path.join(tmpdir(), 'izzy-ds-user-'));
  return { root, home, env: { XDG_CONFIG_HOME: path.join(home, 'config') } };
}
export async function dropFixture(f: Fixture): Promise<void> {
  await removeRepo(f.root);
  await rm(f.home, { recursive: true, force: true });
}

// finalizePlan, writePlan and recordPlan: what a planning command does.
export async function planned(f: Fixture, d: PlanDraft): Promise<Plan> {
  const plan = await finalizePlan(f.root, d, undefined);
  await writePlan(f.root, plan);
  await recordPlan(f.root, plan, f.env);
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
