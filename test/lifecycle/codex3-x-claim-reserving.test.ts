// Codex re-check 3, S1-3 (cross item b/3): the window before the staging folder exists. A begin writes its per-user record
// first (round 14, row 4) and makes the staging folder after it; in between nothing of it is in the checkout, so a planner
// with another per-user folder (another XDG_CONFIG_HOME of the same uid) can't see the transaction there. Invariant under
// test: the checkout claim (`.izzy-ds/apply.lock`) carries the digest a begin is reserving from before its first record
// write until its staging folder exists, and a dead claim carrying one is never taken over by a run that can't finish that
// transaction: publication is refused with `apply --rollback`; the starter's own --rollback, or --adopt from anywhere,
// takes it over and finishes. Every repo, plan and file below is a test input; a stop is stopAt's, as after a kill.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adoptPending, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { stagingDir } from '../../src/lifecycle/plan/journal.js';
import { APPLY_CLAIM_PATH } from '../../src/lifecycle/plan/paths.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let undo: () => void;
beforeEach(() => {
  undo = selfReadsAsDead(); // a stopped run's pid reads as gone, as a killed run's does
});
afterEach(() => undo());
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
const scopeOf = (f: Fixture) => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const recordHolds = (f: Fixture, digest: string) => existsSync(pendingRecordPath(f.env)) && readFileSync(pendingRecordPath(f.env), 'utf8').includes(digest);
const claimText = (f: Fixture) => {
  const file = path.join(f.root, ...APPLY_CLAIM_PATH.split('/'), 'owner.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};
async function fixture() {
  const f = await makeFixture();
  f.root = realpathSync.native(f.root);
  await writeRepoFile(f.root, 'docs/a.md', 'a\n');
  return { f, plan: await planned(f, draft('init', [editA])) };
}
// the first point of the begin where its record holds the transaction and no staging folder is there yet
async function stoppedBeforeStaging() {
  const probe = await fixture();
  const { ops } = await stopAt(scopeOf(probe.f), null, () => beginTransaction(probe.f.root, probe.plan, probe.f.env));
  await dropFixture(probe.f);
  for (let n = 1; n <= ops; n++) {
    const { f, plan } = await fixture();
    const stop = await stopAt(scopeOf(f), { n, after: true }, () => beginTransaction(f.root, plan, f.env));
    if (stop.stopped && recordHolds(f, plan.digest) && !existsSync(path.join(f.root, ...stagingDir(plan.digest).split('/')))) return { f, plan };
    await dropFixture(f);
  }
  throw new Error('no stop point between the record write and the staging folder');
}

describe.skipIf(process.platform === 'win32')('S1-3: the claim carries the digest a begin is reserving', { timeout: 300_000 }, () => {
  it('a planner with another per-user folder is refused publication; its --adopt takes the claim over and planning works again', async () => {
    const { f, plan } = await stoppedBeforeStaging();
    try {
      expect(claimText(f)).toContain(plan.digest);
      const other = { XDG_CONFIG_HOME: path.join(realpathSync.native(tempDir('izzy-ds-user-b-')), 'config') };
      const refused = await writePlan(f.root, plan, other).then(() => null, (e: Error) => e.message);
      expect(refused).toMatch(new RegExp(`stopped while it began transaction ${plan.digest}.*apply --rollback`));
      expect(refused).toContain('apply --rollback --adopt');
      expect(claimText(f)).toContain(plan.digest); // refused without a takeover: the evidence stays
      expect(await adoptPending(f.root, other)).toEqual([]);
      expect(claimText(f)).toBeNull();
      await expect(writePlan(f.root, plan, other)).resolves.toBeUndefined();
    } finally {
      await dropFixture(f);
    }
  });

  it("the starter's own --rollback takes the claim over and finishes", async () => {
    const { f, plan } = await stoppedBeforeStaging();
    try {
      expect(await rollbackPending(f.root, f.env)).toEqual([]);
      expect(claimText(f)).toBeNull();
      expect(recordHolds(f, plan.digest)).toBe(false);
    } finally {
      await dropFixture(f);
    }
  });

  it('a begin that went on past its staging folder leaves no digest in the claim', async () => {
    const { f, plan } = await fixture();
    try {
      await beginTransaction(f.root, plan, f.env);
      expect(claimText(f)).toBeNull(); // released, as every claim is
      expect(await rollbackPending(f.root, f.env)).toEqual([]);
    } finally {
      await dropFixture(f);
    }
  });
});
