// Codex review of PR #21, A3-1 (cross items b/2 and c/1): the lockfile detection chose is checked again right before the
// install starts (runStep, so a resumed apply too): a lockfile swapped for a link to a file outside the repo is refused as
// stale, and the install never runs. Every repo, plan and file below is a test input.
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { PlanError, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture({ 'package.json': '{ "name": "app", "version": "1.0.0" }\n', 'package-lock.json': '{ "lockfileVersion": 3 }\n' });
  undo = selfReadsAsDead();
});
afterEach(async () => {
  undo();
  await dropFixture(f);
});
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
// the lockfile becomes a link to a file outside the repo (the fixture's per-user home stands in for "elsewhere")
const swapLockfile = () => {
  const outside = path.join(f.home, 'elsewhere-lock.json');
  writeFileSync(outside, '{ "lockfileVersion": 3 }\n');
  rmSync(path.join(f.root, 'package-lock.json'));
  symlinkSync(outside, path.join(f.root, 'package-lock.json'));
};
// Codex re-check 3, S1-1: the plan names its lockfile (in `base`, as every planner does), so the swap is now refused at the
// first check that reads it: before the begin (the plan is stale), on a resume (it changed while the apply was
// interrupted), or at the launch (not a plain file); in each, the install never runs
const SWAPPED = /package-lock\.json (isn't a plain file any more|can't be read as the file it was planned against|changed while the apply was interrupted)/;
const refusal = (e: unknown) => e instanceof PlanError && SWAPPED.test(e.message);
const refusedIn = (e: unknown): boolean => refusal(e) || (e instanceof Error && refusal((e as { cause?: unknown }).cause)) || (e instanceof Error && SWAPPED.test(e.message));

describe.skipIf(process.platform === 'win32')('the lockfile checked again before the install (A3-1)', { timeout: limit(60_000) }, () => {
  it('a lockfile swapped for a link after planning: refused, the install never runs', async () => {
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm' }));
    swapLockfile();
    const run = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(refusedIn(err), String(err)).toBe(true);
    expect(run.calls).toEqual([]);
  });

  it('the same on a resumed apply', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    const plan = await planned(f, draft('init', [editA, install], { packageManager: 'npm' }));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    const journal = await loadJournal(f.root);
    await saveJournal(f.root, { ...journal, pending: { ...journal.pending!, done: [0] } });
    swapLockfile();
    const run = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(refusedIn(err), String(err)).toBe(true);
    expect(run.calls).toEqual([]);
  });
});
