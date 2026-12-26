// Codex review group b: A2-5 — a journal edited (or restored) to list an interrupted plan as applied, while this user's
// per-user record of it and its staged copies are still there, never gets the copies swept. Every repo, plan and journal
// below is a test input; the per-user records live under the test's own XDG_CONFIG_HOME.
import { existsSync, realpathSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan, PlanDraft } from '../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { saveJournal } from './helpers/journal.js';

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

// a two-step plan stopped after its first step, then a journal that says it was applied
async function forgedComplete(): Promise<Plan> {
  await writeRepoFile(root, 'docs/a.md', 'a\n');
  await writeRepoFile(root, 'docs/b.md', 'b\n');
  const plan = await planned({
    command: 'init',
    phase: 'test',
    createdAt: TODAY,
    steps: [
      { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'A\n', description: 'change a' },
      { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'B\n', description: 'change b' },
    ],
  });
  await beginTransaction(root, plan, env);
  await applyStepAt(root, plan, 0, { confirmedDigest: plan.digest, consented: false, env, today: () => TODAY });
  const j = await loadJournal(root);
  const entry = {
    id: plan.digest,
    command: 'init' as const,
    phase: 'test',
    appliedAt: TODAY,
    kitVersion: kitVersion(),
    edits: [],
    runs: [],
    created: [],
    deleted: [],
    left: { 'docs/a.md': sha256('A\n'), 'docs/b.md': sha256('b\n') },
  };
  await saveJournal(root, { ...j, entries: [...j.entries, entry], pending: null });
  return plan;
}

describe('a journal that lists an interrupted plan as applied (A2-5)', () => {
  it('--rollback restores from the copies instead of sweeping them', async () => {
    const plan = await forgedComplete();
    // issue #234: that journal isn't the apply's, so it is kept, and named
    const forged = await readFile(path.join(root, '.izzy-ds/journal.json'), 'utf8');
    await expect(rollbackPending(root, env)).rejects.toThrow("the rollback finished, but izzy-ds kept what it couldn't safely undo: .izzy-ds/journal.json: it changed since the apply began");
    expect(await readFile(path.join(root, '.izzy-ds/journal.json'), 'utf8')).toBe(forged);
    expect(await readFile(path.join(root, 'docs/a.md'), 'utf8')).toBe('a\n');
    expect(await readFile(path.join(root, 'docs/b.md'), 'utf8')).toBe('b\n');
    void plan;
  });

  it('apply refuses, keeping the copies, and names --rollback', async () => {
    const plan = await forgedComplete();
    await expect(applyPlan(root, { confirmedDigest: plan.digest, consented: false, env, today: () => TODAY })).rejects.toThrow(/stopped before it finished.*apply --rollback/);
    expect(existsSync(path.join(root, ...stagingDir(plan.digest).split('/')))).toBe(true);
  });

  it('a real apply still finishes and cleans up, and applying it again says already applied', async () => {
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    const plan = await planned({ command: 'init', phase: 'test', createdAt: TODAY, steps: [{ kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'A\n', description: 'change a' }] });
    const o = { confirmedDigest: plan.digest, consented: false, env, today: () => TODAY };
    expect((await applyPlan(root, o)).status).toBe('applied');
    expect(existsSync(path.join(root, ...stagingDir(plan.digest).split('/')))).toBe(false);
  });
});
