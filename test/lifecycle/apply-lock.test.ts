import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, withApplyLock } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';

// Security review I-4: one apply (or rollback) per repo at a time. The lock is held in the per-user folder, keyed by the
// repo's real path; it is stale only when the process that holds it is gone, never because it is old. Every repo,
// plan and lock below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const steps = [
  { kind: 'run' as const, command: ['npm', 'install'], description: 'install' },
  { kind: 'create' as const, path: 'docs/a.md', contents: 'a\n', owner: 'project' as const },
];
// a lock as another izzy-ds process leaves it
async function plantLock(pid: number, startedAt: string): Promise<void> {
  const lock = applyLockPath(realpathSync(f.root), f.env);
  await mkdir(lock, { recursive: true });
  await writeRepoFile(lock, 'owner.json', JSON.stringify({ pid, startedAt, host: hostname() }) + '\n');
}

describe('I-4: one apply per repo at a time', () => {
  it('refuses a second apply and a rollback while one runs; the first ends fully applied', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    let release!: () => void;
    let running!: () => void;
    const started = new Promise<void>((r) => (running = r));
    const gate = new Promise<void>((r) => (release = r));
    const slow = fakeRunner(async () => {
      running();
      await gate; // a long npm install
      return 0;
    });
    const first = applyPlan(f.root, applyOpts(f, plan, { runner: slow.runner }));
    await started;
    const second = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: second.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({ code: 'locked' });
    expect((err as Error).message).toContain(String(process.pid));
    await expect(rollbackPending(f.root, f.env)).rejects.toMatchObject({ code: 'locked' });
    expect(second.calls).toEqual([]);
    release();
    expect((await first).status).toBe('applied');
    expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a\n');
    const journal = await loadJournal(f.root);
    expect(journal.entries).toHaveLength(1);
    expect(journal.pending).toBeNull();
    expect(existsSync(applyLockPath(realpathSync(f.root), f.env))).toBe(false); // released
  });

  it('takes over a lock whose process is gone', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    const gone = spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited
    await plantLock(gone, '2026-10-30T09:00:00.000Z');
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
  });

  it('never takes over a lock because it is old, while its process lives; and keeps the staging folder', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    await plantLock(process.ppid, '2020-01-01T00:00:00.000Z'); // test input: years old, held by a live process
    await writeRepoFile(f.root, `${stagingDir(plan.digest)}/docs/a.md`, 'the other apply staged this\n');
    const run = fakeRunner();
    await expect(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner }))).rejects.toMatchObject({ code: 'locked' });
    expect(run.calls).toEqual([]);
    expect(existsSync(path.join(f.root, stagingDir(plan.digest), 'docs/a.md'))).toBe(true);
    expect(existsSync(path.join(f.root, 'docs/a.md'))).toBe(false);
  });

  it('finalizePlan refuses while an apply holds the lock', async () => {
    await withApplyLock(realpathSync(f.root), f.env, async () => {
      await expect(finalizePlan(f.root, draft('init', steps, { packageManager: 'npm' }), undefined, f.env)).rejects.toMatchObject({ code: 'locked' });
    });
    expect((await finalizePlan(f.root, draft('init', steps, { packageManager: 'npm' }), undefined, f.env)).steps).toHaveLength(2);
  });
});
