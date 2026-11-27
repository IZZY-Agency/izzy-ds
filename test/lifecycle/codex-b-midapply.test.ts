// Codex review group b: A2-4 — a team edit to a file the apply hasn't written yet, made while the apply runs, is never
// overwritten by the rollback in the process that applied: it stays as the team left it, and --rollback keeps it as a
// conflict. Every repo, plan and edit below is a test input; the edit lands through the test's env (a Proxy armed once the
// plan's run step has returned: the apply's next read of it records the folder the create step makes), the one hook the apply gives a test between two of its steps.
import { realpathSync, writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import type { CommandRunner } from '../../src/lifecycle/plan/run.js';
import type { Plan, PlanDraft } from '../../src/lifecycle/plan/types.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { withLockfile, withPlannedReads } from './helpers/apply-fixture.js';

const TODAY = '2026-11-27';
let root = '';
let home = '';
let base: NodeJS.ProcessEnv = {};
beforeEach(async () => {
  root = realpathSync.native(await makeRepo({}));
  home = tempDir('izzy-ds-user-');
  base = { XDG_CONFIG_HOME: path.join(home, 'config') };
});
afterEach(async () => {
  await removeRepo(root);
  await rm(home, { recursive: true, force: true });
});

async function planned(d: PlanDraft): Promise<Plan> {
  if (d.packageManager != null && (d.steps ?? []).some((s) => s.kind === 'run')) await withLockfile(root, d.packageManager, d.packageDir ?? '.'); // A3-1
  const plan = await finalizePlan(root, withPlannedReads(d)); // the lockfile in `reads`, as a planner names it
  await recordPlan(root, plan, base);
  await writePlan(root, plan);
  return plan;
}

describe('a team edit to a later step\'s file while the apply runs (A2-4)', () => {
  it('is left as the team saved it, and --rollback keeps it', async () => {
    await writeRepoFile(root, 'package.json', '{\n  "name": "app",\n  "private": true\n}\n');
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    await writeRepoFile(root, 'docs/b.md', 'b\n');
    const plan = await planned({
      command: 'init',
      phase: 'test',
      createdAt: TODAY,
      packageManager: 'npm',
      steps: [
        { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'A\n', description: 'change a' },
        { kind: 'run', command: ['npm', 'install'], description: 'install' },
        { kind: 'create', path: 'docs/new/c.md', contents: 'c\n', owner: 'project' },
        { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'B\n', description: 'change b' },
      ],
    } as PlanDraft);
    let armed = false;
    const env = new Proxy(base, {
      get(t, k) {
        if (armed) {
          armed = false;
          writeFileSync(path.join(root, 'docs/b.md'), 'team edit\n'); // test input: the team saves b.md
        }
        return Reflect.get(t, k);
      },
    });
    const runner: CommandRunner = async () => {
      armed = true;
      return { code: 0, stderr: '' };
    };
    await expect(applyPlan(root, { confirmedDigest: plan.digest, consented: false, env, today: () => TODAY, runner })).rejects.toThrow(
      /docs\/b\.md changed while izzy-ds was applying the plan; the rollback is not finished: .*docs\/b\.md: it changed while izzy-ds was applying the plan, and izzy-ds never wrote it/,
    );
    expect(await readFile(path.join(root, 'docs/b.md'), 'utf8')).toBe('team edit\n');
    await expect(rollbackPending(root, base)).rejects.toThrow(/docs\/b\.md: changed since the apply stopped; izzy-ds kept your version/);
    expect(await readFile(path.join(root, 'docs/b.md'), 'utf8')).toBe('team edit\n');
    expect(await readFile(path.join(root, 'docs/a.md'), 'utf8')).toBe('a\n');
  });
});
