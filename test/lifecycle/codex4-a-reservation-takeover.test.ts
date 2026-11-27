// Codex re-check 4 T1-4. Invariant: from the first stop point of the rollback that takes a reserving claim over until the
// private record no longer holds the digest, the checkout claim carries it: a stop anywhere in between never leaves a
// record holding the digest next to a claim that doesn't name it (another XDG user could publish over the plan). Swept over
// every stop point (both sides of every disk call) of the rollback. A stop is stopAt's, as after a kill; inputs are tests'.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { stagingDir } from '../../src/lifecycle/plan/journal.js';
import { APPLY_CLAIM_PATH } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let undo: () => void;
beforeEach(() => {
  undo = selfReadsAsDead();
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
// The begin's stop point between the record write and the staging folder: found once (its index is the same in every
// fresh fixture), so each rollback stop point below costs one fixture and one stopped begin, not a search over the begin's
// stop points (round-4 cross: the search per point made this test take ten minutes under load).
async function beginStopPoint(): Promise<number> {
  const probe = await fixture();
  const { ops } = await stopAt(scopeOf(probe.f), null, () => beginTransaction(probe.f.root, probe.plan, probe.f.env));
  await dropFixture(probe.f);
  for (let n = 1; n <= ops; n++) {
    const { f, plan } = await fixture();
    try {
      const stop = await stopAt(scopeOf(f), { n, after: true }, () => beginTransaction(f.root, plan, f.env));
      if (stop.stopped && recordHolds(f, plan.digest) && !existsSync(path.join(f.root, ...stagingDir(plan.digest).split('/')))) return n;
    } finally {
      await dropFixture(f);
    }
  }
  throw new Error('no stop point between the record write and the staging folder');
}
async function stoppedBeforeStaging(n: number) {
  const { f, plan } = await fixture();
  const stop = await stopAt(scopeOf(f), { n, after: true }, () => beginTransaction(f.root, plan, f.env));
  expect(stop.stopped && recordHolds(f, plan.digest) && !existsSync(path.join(f.root, ...stagingDir(plan.digest).split('/')))).toBe(true);
  return { f, plan };
}

describe.skipIf(process.platform === 'win32')('T1-4: a stop during the takeover keeps the reservation in the claim', { timeout: 120_000 }, () => {
  it('at every stop point of the rollback, a record holding the digest has a claim naming it', async () => {
    const at = await beginStopPoint();
    const first = await stoppedBeforeStaging(at);
    const { ops } = await stopAt(scopeOf(first.f), null, () => rollbackPending(first.f.root, first.f.env));
    await dropFixture(first.f);
    expect(ops).toBeGreaterThan(0);
    let swept = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [true]) { // a stop before a call is the stop after the one before it
        const { f, plan } = await stoppedBeforeStaging(at);
        try {
          const stop = await stopAt(scopeOf(f), { n, after }, () => rollbackPending(f.root, f.env));
          if (!stop.stopped) continue;
          swept++;
          if (recordHolds(f, plan.digest)) expect(claimText(f), `stop ${n}${after ? ' after' : ' before'}`).toContain(plan.digest);
        } finally {
          await dropFixture(f);
        }
      }
    }
    expect(swept).toBeGreaterThan(0);
  });
});
