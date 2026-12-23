// Codex review of PR #21, A1-3 (cross items a/3 and b/3): the readers of this run's pending record outside withApplyLock
// (recordHere, so the start and plan gates and ownerOf; the ownership pre-check's record reads) must refuse a per-user
// folder inside the checkout, as withApplyLock does, so the repository's own files never make a transaction this run's.
// The transaction is begun with a per-user folder outside the checkout, then that folder's records are copied into a
// folder of the checkout the next run is pointed at. Every repo, plan and record is a test input.
import { cpSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertApplyMayStart, assertMayPlan, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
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
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit x' };

describe.skipIf(process.platform === 'win32')('a per-user record inside the checkout (A1-3, the unlocked readers)', { timeout: limit(60_000) }, () => {
  it('is refused by the gates and never makes the pending transaction this run’s', async () => {
    const root = realpathSync.native(f.root);
    await writeRepoFile(root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await beginTransaction(root, plan, f.env);
    // the checkout now holds a copy of the per-user folder, records and all, and the next run's config folder is in it
    const inside = { XDG_CONFIG_HOME: path.join(root, 'ci', '.config') };
    cpSync(userStateDir(f.env), userStateDir(inside), { recursive: true, preserveTimestamps: true });

    // not this run's: refused before any write, naming the run that can finish it, with the record outside the checkout
    const outside = new RegExp(`with its record in ${realpathSync.native(userStateDir(f.env)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};[^]*apply --rollback`);
    await expect(assertApplyMayStart(root, inside)).rejects.toThrow(outside);
    await expect(assertMayPlan(root, inside)).rejects.toThrow(outside);
    await expect(rollbackPending(root, inside)).rejects.toThrow(outside);
    expect(readFileSync(path.join(root, 'docs/x.md'), 'utf8')).toBe('x\n');
    expect((await loadJournal(root)).pending?.id).toBe(plan.digest);
  });
});
