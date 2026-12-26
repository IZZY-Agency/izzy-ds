// Codex re-check R2-8: an older izzy-ds wrote no `completed` into its per-user record, so a successful apply of it stopped
// after its final journal save, before the clean-up, looks like an interrupted one the journal lists as applied (A2-5).
// --rollback never undoes it on its own: it keeps the copies and names both ways on, and each finishes. A record this
// izzy-ds wrote (marksCompletion) with no `completed` never finished, and is rolled back as A2-5 says. Every repo, plan,
// journal and record below is a test input; the old format is made by removing the stamp from a record this build wrote.
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { type ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { JOURNAL_PATH, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  f.root = realpathSync.native(f.root);
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(f);
}, limit(60_000));
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'A\n', description: 'change a' };
const editB: ApplyStep = { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'B\n', description: 'change b' };
const read = (rel: string) => readFileSync(path.join(f.root, ...rel.split('/')), 'utf8');

// both steps applied and the journal's final entry saved, pending cleared: a successful apply stopped before its clean-up
async function finishedBeforeCleanUp(legacy: boolean): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/a.md', 'a\n');
  await writeRepoFile(f.root, 'docs/b.md', 'b\n');
  const plan = await planned(f, draft('init', [editA, editB]));
  await beginTransaction(f.root, plan, f.env);
  for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
  const j = await loadJournal(f.root);
  const entry = {
    id: plan.digest,
    command: 'init' as const,
    phase: 'test',
    appliedAt: '2026-10-30',
    kitVersion: kitVersion(),
    edits: [],
    runs: [],
    created: [],
    deleted: [],
    left: { 'docs/a.md': sha256('A\n'), 'docs/b.md': sha256('B\n') },
  };
  await saveJournal(f.root, { ...j, entries: [...j.entries, entry], pending: null });
  if (legacy) {
    const file = pendingRecordPath(f.env);
    const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, Record<string, unknown>> };
    for (const r of Object.values(all.transactions)) delete r.marksCompletion;
    writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
  }
  return plan;
}
const staging = (plan: Plan) => path.join(f.root, ...stagingDir(plan.digest).split('/'));

describe.skipIf(process.platform === 'win32')('R2-8: an older record whose apply the journal lists as applied', { timeout: limit(60_000) }, () => {
  it('--rollback keeps the copies and the applied files, naming both ways on', async () => {
    const plan = await finishedBeforeCleanUp(true);
    const said = await rollbackPending(f.root, f.env).then(() => 'finished', (e: Error) => e.message);
    const dir = stagingDir(plan.digest);
    expect(said).toBe(
      `${JOURNAL_PATH} lists the apply ${plan.digest} as applied, but its per-user record, from an older izzy-ds, can't show that the apply finished, and ` +
        `${dir} still holds the copies from before it, so izzy-ds changed nothing: if that apply finished, move ${dir} out of the repo, ` +
        `then run ${cliAt(f.root)} apply --rollback, which clears its record; to undo it instead, delete the entry ${plan.digest} from ${JOURNAL_PATH}, then run ${cliAt(f.root)} apply --rollback, ` +
        'which restores the copies',
    );
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['A\n', 'B\n']);
    expect(existsSync(staging(plan))).toBe(true);
  });

  it('the first way: the copies moved out, --rollback clears the record and the apply stands', async () => {
    const plan = await finishedBeforeCleanUp(true);
    await rollbackPending(f.root, f.env).catch(() => undefined);
    const moved = path.join(f.home, 'kept-copies');
    renameSync(staging(plan), moved);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['A\n', 'B\n']);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('already-applied');
    rmSync(moved, { recursive: true, force: true });
  });

  it('the second way: the entry deleted, --rollback restores the copies', async () => {
    const plan = await finishedBeforeCleanUp(true);
    await rollbackPending(f.root, f.env).catch(() => undefined);
    const j = await loadJournal(f.root);
    await saveJournal(f.root, { ...j, entries: j.entries.filter((e) => e.id !== plan.digest) });
    expect((await rollbackPending(f.root, f.env)).sort()).toEqual(['docs/a.md', 'docs/b.md']);
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['a\n', 'b\n']);
    expect(existsSync(staging(plan))).toBe(false);
  });

  it("this build's record with no completion is rolled back on its own (A2-5 holds)", async () => {
    await finishedBeforeCleanUp(false);
    // issue #234: the journal that lists it isn't one the apply left, so it is kept, and named
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e as ApplyError);
    expect(err).toMatchObject({ name: 'ApplyError', message: expect.stringContaining("the rollback finished, but izzy-ds kept what it couldn't safely undo: .izzy-ds/journal.json: it changed since the apply began") });
    expect((err as ApplyError).restored.toSorted()).toEqual(['docs/a.md', 'docs/b.md']);
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['a\n', 'b\n']);
  });
});
