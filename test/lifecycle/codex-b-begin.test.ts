// Codex review group b: A2-6 — a staging folder already at the plan's name, which no record of this user's claims, is
// never written into or removed by a new apply's begin. Every repo, plan and copy below is a test input; the per-user
// records live under the test's own XDG_CONFIG_HOME.
import { realpathSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan, PlanDraft } from '../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';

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
  const plan = await finalizePlan(root, d);
  await recordPlan(root, plan, env);
  await writePlan(root, plan);
  return plan;
}

describe('a same-digest staging folder nothing claims (A2-6)', () => {
  it('is refused before begin writes anything, and kept as it is', async () => {
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    const plan = await planned({ command: 'init', phase: 'test', createdAt: TODAY, steps: [{ kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'A\n', description: 'change a' }] });
    // an earlier transaction's copies, its owner metadata lost (test input)
    await writeRepoFile(root, `${stagingDir(plan.digest)}/docs/a.md`, 'the only copy from before\n');
    await expect(applyPlan(root, { confirmedDigest: plan.digest, consented: false, env, today: () => TODAY })).rejects.toThrow(
      new RegExp(`${stagingDir(plan.digest)} already exists, and no apply izzy-ds can finish claims it.*apply --rollback --adopt`),
    );
    expect(await readFile(path.join(root, ...stagingDir(plan.digest).split('/'), 'docs/a.md'), 'utf8')).toBe('the only copy from before\n');
    expect(await readFile(path.join(root, 'docs/a.md'), 'utf8')).toBe('a\n');
  });
});
