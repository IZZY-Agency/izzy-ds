// Codex review A2-12: a resumed apply never skips over a completed file step whose path went back to its plan-time bytes:
// it refuses, changes nothing, and --rollback keeps the file as it is. Every repo, plan and file below is a test input.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { saveJournal } from './helpers/journal.js';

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
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit x' };
const editY: ApplyStep = { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y2\n', description: 'edit y' };
const read = (rel: string) => (existsSync(path.join(f.root, rel)) ? readFileSync(path.join(f.root, rel), 'utf8') : null);

// step 1 applied and recorded done, as a run stopped right after that step's journal save leaves it
async function doneFirst(plan: Plan): Promise<void> {
  await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
  const journal = await loadJournal(f.root);
  await saveJournal(f.root, { ...journal, pending: { ...journal.pending!, done: [0] } });
  expect(read('docs/x.md')).toBe('x2\n');
}

describe('resuming after a completed step whose file was put back (A2-12)', () => {
  it('refuses, leaves the files as they are, and records no entry', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [editX, editY]));
    await beginTransaction(f.root, plan, f.env);
    await doneFirst(plan);
    writeFileSync(path.join(f.root, 'docs/x.md'), 'x\n'); // test input: someone puts docs/x.md back while it is stopped
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toThrow(
      /^docs\/x\.md no longer holds what the apply wrote to it before it was interrupted; run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback, then plan again$/,
    );
    expect([read('docs/x.md'), read('docs/y.md')]).toEqual(['x\n', 'y\n']);
    const journal = await loadJournal(f.root);
    expect([journal.entries.length, journal.pending?.id]).toEqual([0, plan.digest]);
  });

  it('a completed step whose file still holds its result resumes as before', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [editX, editY]));
    await beginTransaction(f.root, plan, f.env);
    await doneFirst(plan);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect([read('docs/x.md'), read('docs/y.md')]).toEqual(['x2\n', 'y2\n']);
  });
});
