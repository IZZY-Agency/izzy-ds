// Codex re-check 3, group b: the staging reservation. S1-3: at every point a begin can stop with its staging folder made, a
// planner using another per-user folder (another XDG_CONFIG_HOME of the same uid) is refused, owner.json written yet or not;
// before the folder (the record alone, round 14, row 4) nothing is in the checkout and its own --rollback finishes. S2-1: a rollback reads and
// removes only the staging folder its record's begin made (by identity): another one moved in at that name is left as it
// is, copies and all. Every repo, plan and file below is a test input; a stop is stopAt's, as after a kill.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertMayPlan, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/journal.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { limit } from '../helpers/limits.js';

let undo: () => void;
beforeEach(() => {
  undo = selfReadsAsDead();
});
afterEach(() => undo());
const posix = process.platform !== 'win32';
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
const editB: ApplyStep = { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'b2\n', description: 'edit b' };
const scopeOf = (f: Fixture) => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
async function fixture(): Promise<{ f: Fixture; plan: Awaited<ReturnType<typeof planned>> }> {
  const f = await makeFixture();
  f.root = realpathSync.native(f.root);
  await writeRepoFile(f.root, 'docs/a.md', 'a\n');
  await writeRepoFile(f.root, 'docs/b.md', 'b\n');
  return { f, plan: await planned(f, draft('init', [editA, editB])) };
}
const recordHolds = (f: Fixture, digest: string) => {
  const file = pendingRecordPath(f.env);
  if (!existsSync(file)) return false;
  return JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))).includes(digest);
};

describe.skipIf(!posix)('S1-3: a begin stopped at any point, a planner with another per-user folder', { timeout: 300_000 }, () => {
  it('is refused whenever a per-user record names the transaction', async () => {
    const probe = await fixture();
    const { ops } = await stopAt(scopeOf(probe.f), null, () => beginTransaction(probe.f.root, probe.plan, probe.f.env));
    await dropFixture(probe.f);
    expect(ops).toBeGreaterThan(3);
    const failures: string[] = [];
    let held = 0;
    let recordOnly = 0;
    for (let n = 1; n <= ops; n++) {
      const { f, plan } = await fixture();
      const other = { XDG_CONFIG_HOME: path.join(realpathSync.native(tempDir('izzy-ds-user-b-')), 'config') };
      try {
        const stop = await stopAt(scopeOf(f), { n, after: true }, () => beginTransaction(f.root, plan, f.env));
        if (!stop.stopped) continue;
        if (!recordHolds(f, plan.digest)) continue;
        if (!existsSync(path.join(f.root, ...stagingDir(plan.digest).split('/')))) {
          // the record alone (round 14, row 4: it comes first): nothing is in the checkout, nothing was written; its own
          // --rollback finishes with nothing to restore
          recordOnly += 1;
          const own = await rollbackPending(f.root, f.env).then((r) => JSON.stringify(r), (e: Error) => e.message);
          if (own !== '[]') failures.push(`stopped after op ${n}: the record alone, its own --rollback said ${own}`);
          continue;
        }
        held += 1;
        const refused = await assertMayPlan(f.root, other).then(() => null, (e: Error) => e.message);
        if (refused === null) failures.push(`stopped after op ${n}: the record holds ${plan.digest} and its staging folder is there, but a planner with another per-user folder may publish`);
      } finally {
        await dropFixture(f);
      }
    }
    expect([held > 0, recordOnly > 0]).toEqual([true, true]);
    expect(failures).toEqual([]);
  });
});

describe.skipIf(!posix)('S2-1: another folder moved in at the staging name after a stop', { timeout: limit(60_000) }, () => {
  it('--rollback reads nothing from it and removes nothing of it', async () => {
    const { f, plan } = await fixture();
    try {
      // stopped right before step 2's write: step 1 is written and checkpointed
      const stop = await stopAt(scopeOf(f), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', 'docs/b.md')));
      expect(stop.stopped).toBe(true);
      expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a2\n');
      // test input: the team moves this apply's folder aside and an older one, with copies of its own, in at its name
      const at = path.join(f.root, ...stagingDir(plan.digest).split('/'));
      renameSync(at, `${at}-aside`);
      mkdirSync(path.join(at, 'docs'), { recursive: true });
      writeFileSync(path.join(at, 'docs', 'a.md'), 'a\n'); // the same bytes as this apply's copy: still not this apply's
      writeFileSync(path.join(at, 'only-copy.txt'), 'the only copy\n');
      const said = await rollbackPending(f.root, f.env).then((r) => JSON.stringify(r), (e: Error) => e.message);
      expect(readFileSync(path.join(at, 'only-copy.txt'), 'utf8')).toBe('the only copy\n');
      expect(existsSync(path.join(f.root, ...backupPath(plan.digest, 'docs/a.md').split('/')))).toBe(true);
      expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a2\n'); // nothing read from the folder moved in
      expect(said).toMatch(/docs\/a\.md/);
    } finally {
      await dropFixture(f);
    }
  });
});
