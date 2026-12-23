// Codex review A2-14: an apply's per-step checkpoint is one small write of staging's progress file, never a rewrite of the
// journal with every backup mapping, so a many-file sync costs near-linear work. The work is counted, not timed: the
// journal is written (its temp file opened) at begin and at the end only, whatever the number of steps, and each
// checkpoint writes a fixed-size file. A stop between steps still resumes from the checkpoint. Every repo, plan and file
// below is a test input.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, backupPath, loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
});
afterEach(async () => {
  undo();
  await dropFixture(f);
});
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const creates = (n: number): ApplyStep[] => Array.from({ length: n }, (_, i) => ({ kind: 'create', path: `docs/many/f${String(i).padStart(4, '0')}.md`, contents: `${i}\n`, owner: 'project' }));

// how many times an apply of `n` creates writes the journal (opens its temp file)
async function journalWrites(n: number): Promise<number> {
  const plan = await planned(f, draft('init', creates(n)));
  const journalTemp = tempNameFor(plan.digest, 'file', JOURNAL_PATH);
  const j = await stopAt(scope(), null, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'open' && (a[0] ?? '').endsWith(`${path.sep}${journalTemp}`));
  expect(existsSync(path.join(f.root, 'docs/many', `f${String(n - 1).padStart(4, '0')}.md`))).toBe(true);
  return j.ops;
}

describe('the per-step checkpoint (A2-14)', () => {
  it('writes the journal twice whatever the number of steps', { timeout: 120_000 }, async () => {
    const small = await journalWrites(20);
    await dropFixture(f);
    f = await makeFixture();
    expect([small, await journalWrites(200)]).toEqual([2, 2]);
  });

  it('a stop after some steps: the progress file counts them, the journal lists none, and the resume finishes', { timeout: limit(60_000) }, async () => {
    const plan = await planned(f, draft('init', creates(10)));
    const progress = path.join(f.root, ...backupPath(plan.digest, '.izzy-ds/progress.json').split('/'));
    // stopped right before step 6 writes its file
    const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', 'docs/many/f0005.md')));
    expect(stop.stopped).toBe(true);
    // re-check 4, T2-2: five done, and step 6 named as the one being written
    expect(JSON.parse(readFileSync(progress, 'utf8'))).toEqual({ version: 2, id: plan.digest, done: 5, writing: 5 });
    expect((await loadJournal(f.root)).pending?.done).toEqual([]);
    const resumed = fakeRunner();
    expect(await applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner }))).toMatchObject({ status: 'applied', applied: 5 });
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});
