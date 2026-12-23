// Review 1, L01. Invariant: `apply --rollback --adopt` acts only on the evidence staging holds in the checkout it adopts
// from. A private write mark in the per-user folder names a checkout by its real path; a path another checkout was moved
// into is not that checkout, so an adopted rollback never reads the mark there as its own. Every repo, plan and file below is
// a test input; a stop is stopAt's.
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adoptPending, applyPlan } from '../../src/lifecycle/plan/apply.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let a: Fixture;
let b: Fixture;
let aMoved: string;
let undo: () => void;
beforeEach(async () => {
  a = await makeFixture({ 'docs/keep.md': 'kept\n' });
  a.root = realpathSync.native(a.root);
  // checkout B: the same files, the same user and per-user state folder (two worktrees of one repository)
  b = { ...a, root: realpathSync.native(await makeRepo({ 'package-lock.json': FIXTURE_LOCKFILE, 'docs/keep.md': 'kept\n' })) };
  aMoved = path.join(realpathSync.native(tempDir('izzy-ds-moved-')), 'a');
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await removeRepo(b.root);
  await removeRepo(aMoved);
  await dropFixture(a);
}, limit(60_000));
const NEW = 'new\n';
const createFirst: ApplyStep = { kind: 'create', path: 'docs/first.md', contents: 'first\n', owner: 'project' };
const createNew: ApplyStep = { kind: 'create', path: 'docs/new.md', contents: NEW, owner: 'project' };
const scope = (f: Fixture) => [f.root, f.home, realpathSync.native(f.home)];
const privateMark = (op: string, args: readonly string[]) =>
  op === 'rename' && /^progress-.*\.json$/.test(path.basename(args[1] ?? '')) && [userStateDir(a.env), realpathSync.native(userStateDir(a.env))].includes(path.dirname(args[1] ?? ''));
const markLock = (op: string, args: readonly string[]) => op === 'rename' && /^progress-.*\.json\.lock$/.test(path.basename(args[1] ?? ''));
const marks = () => readdirSync(userStateDir(a.env)).filter((n) => n.startsWith('progress-') && n.endsWith('.json'));

describe.skipIf(process.platform === 'win32')('L01: an adopted rollback in a path another checkout was moved into', { timeout: limit(60_000) }, () => {
  it("never deletes the file B's developer made on the evidence of A's write mark", async () => {
    const pa = await planned(a, draft('init', [createFirst, createNew]));
    const pb = await planned(b, draft('init', [createFirst, createNew]));
    expect(pb.digest).toBe(pa.digest);
    // B stops before it marks its second create step (its first is done, so staging holds B's checkpoint); A stops
    // right after its mark for that step is in place
    expect((await stopAt(scope(b), { n: 2, after: false }, () => applyPlan(b.root, applyOpts(b, pb)), markLock)).stopped).toBe(true);
    expect((await stopAt(scope(a), { n: 2, after: true }, () => applyPlan(a.root, applyOpts(a, pa)), privateMark)).stopped).toBe(true);
    expect(marks()).toHaveLength(2); // B's for its first step (under B's old path), A's for its second (under A's)
    writeFileSync(path.join(b.root, 'docs', 'new.md'), NEW); // test input: B's developer makes the file, with the planned bytes
    // A is moved away, B into A's old path; the per-user record file is lost
    const oldA = a.root;
    renameSync(oldA, aMoved);
    renameSync(b.root, oldA);
    b.root = oldA;
    rmSync(pendingRecordPath(a.env), { force: true });
    expect((await loadJournal(b.root)).pending?.id).toBe(pb.digest);
    // the adopted rollback reverts B's first step and keeps B's developer's file, which no evidence of B's says B wrote
    await expect(adoptPending(b.root, b.env)).rejects.toThrow('docs/new.md: changed since the apply stopped; izzy-ds kept your version (the apply had created it).');
    expect(existsSync(path.join(b.root, 'docs', 'first.md')), "B's first step, reverted").toBe(false);
    expect(existsSync(path.join(b.root, 'docs', 'new.md')), "B's developer's file").toBe(true);
    expect(readFileSync(path.join(b.root, 'docs', 'new.md'), 'utf8')).toBe(NEW);
  });
});
