// Issue #24, U1-6. Invariant: the private checkpoint (the per-user write mark a rollback trusts as evidence of the apply's
// own write) belongs to one checkout: another checkout applying a plan with the same digest, sharing the per-user state
// folder, neither reads it as its own nor removes it. Every repo, plan and file below is a test input; a stop is stopAt's.
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { userStateDir } from '../../src/lifecycle/user-dir.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let a: Fixture;
let b: Fixture;
let undo: () => void;
beforeEach(async () => {
  a = await makeFixture({ 'docs/keep.md': 'kept\n' });
  a.root = realpathSync.native(a.root);
  // checkout B: the same files, the same user and per-user state folder (two worktrees of one repository)
  b = { ...a, root: realpathSync.native(await makeRepo({ 'package-lock.json': FIXTURE_LOCKFILE, 'docs/keep.md': 'kept\n' })) };
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await removeRepo(b.root);
  await dropFixture(a);
}, limit(60_000));
const NEW = 'new\n';
const createNew: ApplyStep = { kind: 'create', path: 'docs/new.md', contents: NEW, owner: 'project' };
const scope = (f: Fixture) => [f.root, f.home, realpathSync.native(f.home)];
// the rename of a write mark into place in the per-user folder (not its staging in its lock folder, nor the lock's own)
const privateMark = (op: string, args: readonly string[]) =>
  op === 'rename' && /^progress-.*\.json$/.test(path.basename(args[1] ?? '')) && [userStateDir(a.env), realpathSync.native(userStateDir(a.env))].includes(path.dirname(args[1] ?? ''));
// B's first step toward its write mark: taking the mark's lock (so B marks nothing)
const markLock = (op: string, args: readonly string[]) => op === 'rename' && /^progress-.*\.json\.lock$/.test(path.basename(args[1] ?? ''));
const marks = () => readdirSync(userStateDir(a.env)).filter((n) => n.startsWith('progress-') && n.endsWith('.json')); // the marks, not their lock folders

describe.skipIf(process.platform === 'win32')('U1-6: two checkouts apply plans with one digest, sharing the per-user state folder', { timeout: limit(60_000) }, () => {
  it("B's rollback never takes A's write mark for its own, and keeps the file B's developer made", async () => {
    const pa = await planned(a, draft('init', [createNew]));
    const pb = await planned(b, draft('init', [createNew]));
    expect(pb.digest).toBe(pa.digest);
    // B stops before it takes its write mark's lock; A stops right after its mark is in place
    expect((await stopAt(scope(b), { n: 1, after: false }, () => applyPlan(b.root, applyOpts(b, pb)), markLock)).stopped).toBe(true);
    expect((await stopAt(scope(a), { n: 1, after: true }, () => applyPlan(a.root, applyOpts(a, pa)), privateMark)).stopped).toBe(true);
    expect(marks()).toHaveLength(1);
    writeFileSync(path.join(b.root, 'docs', 'new.md'), NEW); // test input: B's developer makes the file, with the planned bytes
    const notes: string[] = [];
    // review 1 L12: the rollback runs to its end and keeps B's file as the developer's (completed, with a kept file)
    await expect(rollbackPending(b.root, b.env, { note: (s) => notes.push(s) })).rejects.toThrow(
      'the rollback finished, but izzy-ds kept files that changed since the apply stopped: docs/new.md: changed since the apply stopped; izzy-ds kept your version (the apply had created it).',
    );
    expect((await loadJournal(b.root)).pending, "B's pending").toBeFalsy();
    expect(readFileSync(path.join(b.root, 'docs', 'new.md'), 'utf8')).toBe(NEW);
    expect(marks(), "A's mark").toHaveLength(1);
  });

  it("A's mark stays A's after B's rollback, and A's own rollback still removes what A wrote", async () => {
    const pa = await planned(a, draft('init', [createNew]));
    const pb = await planned(b, draft('init', [createNew]));
    expect((await stopAt(scope(b), { n: 1, after: false }, () => applyPlan(b.root, applyOpts(b, pb)), markLock)).stopped).toBe(true);
    const write = (op: string, args: readonly string[]) => op === 'rename' && (args[1] ?? '') === path.join(a.root, 'docs', 'new.md');
    expect((await stopAt(scope(a), { n: 1, after: true }, () => applyPlan(a.root, applyOpts(a, pa)), write)).stopped).toBe(true);
    // review 1 L12: B's rollback succeeds (B wrote nothing), and B has nothing pending after it
    await expect(rollbackPending(b.root, b.env)).resolves.toBeInstanceOf(Array);
    expect((await loadJournal(b.root)).pending, "B's pending").toBeFalsy();
    expect(marks(), "A's mark").toHaveLength(1);
    await rollbackPending(a.root, a.env);
    expect(existsSync(path.join(a.root, 'docs', 'new.md'))).toBe(false);
  });
});
