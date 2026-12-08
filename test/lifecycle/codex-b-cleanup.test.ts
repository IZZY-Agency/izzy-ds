// Codex review group a's cross item 2 for group b (A1-5, A1-2): an apply's clean-up removes .izzy-ds/plan.json and plan.diff
// only while plan.json still holds the plan it applied. Another run (another per-user folder, so another lock) that
// publishes its plan while this apply runs keeps it. Every repo, plan and file below is a test input; the other run's
// publication lands from the test's runner, the one hook the apply gives a test between two of its steps.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../src/lifecycle/plan/run.js';
import { PLAN_DIFF_PATH, PLAN_PATH, type Plan, type PlanDraft } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { withLockfile, withPlannedReads } from './helpers/apply-fixture.js';

const TODAY = '2026-11-27';
let root = '';
let home = '';
let env: NodeJS.ProcessEnv = {};
beforeEach(async () => {
  root = realpathSync.native(await makeRepo({}));
  home = tempDir('izzy-ds-user-');
  env = { XDG_CONFIG_HOME: path.join(home, 'config') };
});
afterEach(async () => {
  await removeRepo(root);
  await rm(home, { recursive: true, force: true });
});
async function planned(d: PlanDraft): Promise<Plan> {
  if (d.packageManager != null && (d.steps ?? []).some((s) => s.kind === 'run')) await withLockfile(root, d.packageManager, d.packageDir ?? '.'); // A3-1
  const plan = await finalizePlan(root, withPlannedReads(d)); // the lockfile in `reads`, as a planner names it
  await recordPlan(root, plan, env);
  await writePlan(root, plan);
  return plan;
}
const at = (rel: string) => path.join(root, ...rel.split('/'));
const draftOf = (after: string): PlanDraft =>
  ({
    command: 'init',
    phase: 'test',
    createdAt: TODAY,
    packageManager: 'npm',
    steps: [
      { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after, description: 'change a' },
      { kind: 'run', command: ['npm', 'install'], description: 'install' },
    ],
  }) as PlanDraft;

describe('the clean-up after an apply (group a, cross item 2)', () => {
  it('leaves plan.json and plan.diff when another run published its plan while the apply ran', async () => {
    await writeRepoFile(root, 'package.json', '{\n  "name": "app",\n  "private": true\n}\n');
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    const other = await planned(draftOf('other\n'));
    const otherFiles = [readFileSync(at(PLAN_PATH), 'utf8'), readFileSync(at(PLAN_DIFF_PATH), 'utf8')] as const;
    const plan = await planned(draftOf('A\n'));
    expect(plan.digest).not.toBe(other.digest);
    const runner: CommandRunner = async () => {
      writeFileSync(at(PLAN_DIFF_PATH), otherFiles[1]); // test input: the other run publishes its plan
      writeFileSync(at(PLAN_PATH), otherFiles[0]);
      return { code: 0, stderr: '' };
    };
    const r = await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => TODAY, runner });
    expect(r.status).toBe('applied');
    expect(await readFile(at('docs/a.md'), 'utf8')).toBe('A\n');
    expect([await readFile(at(PLAN_PATH), 'utf8'), await readFile(at(PLAN_DIFF_PATH), 'utf8')]).toEqual([...otherFiles]);
  });

  it('removes both when plan.json still holds the applied plan', async () => {
    await writeRepoFile(root, 'package.json', '{\n  "name": "app",\n  "private": true\n}\n');
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    const plan = await planned(draftOf('A\n'));
    const runner: CommandRunner = async () => ({ code: 0, stderr: '' });
    expect((await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => TODAY, runner })).status).toBe('applied');
    expect([await readFile(at(PLAN_PATH)).catch(() => null), await readFile(at(PLAN_DIFF_PATH)).catch(() => null)]).toEqual([null, null]);
  });
});
