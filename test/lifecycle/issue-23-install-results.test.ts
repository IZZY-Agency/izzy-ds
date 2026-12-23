// Issue #23: the install results recovery acts on, after an install that failed, or that ran more than once across stops.
// - U2-2, U3-2: the in-process rollback after a failed step acts on the one reconciled record (the private record merged with
//   staging's trusted copy of the steps), as a resume and --rollback do, so the lockfile an install left is restored.
// - U2-3, U4-4: a completed run step's state, for resume, is the last one it recorded; an earlier attempt's state is
//   rollback evidence only, so a lockfile put back to an earlier attempt's bytes is refused.
// Every repo, plan, lockfile and file below is a test input; a stop is stopAt's, as after a kill.
import { existsSync, promises as fsp, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture({ 'package.json': '{ "name": "app", "version": "1.0.0" }\n' });
  f.root = realpathSync.native(f.root);
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(f);
}, limit(60_000));
const posix = process.platform !== 'win32';
const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit x' };
// test inputs: what one install attempt leaves, and what a later attempt leaves
const A = '{ "lockfileVersion": 3, "packages": { "": { "name": "app" } } }\n';
const B = '{ "lockfileVersion": 3, "packages": { "": { "name": "app", "version": "1.0.0" } } }\n';
const writes = (text: string) => fakeRunner(async () => (writeFileSync(at('package-lock.json'), text), 0));
const failure = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const stepsRename = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith(path.join('.izzy-ds', 'transaction.json'));
const progressRename = (op: string, a: readonly string[]) =>
  op === 'rename' && (a[1] ?? '').endsWith(path.join('.izzy-ds', 'progress.json')) && !(existsSync(a[0]!) && readFileSync(a[0]!, 'utf8').includes('"writing"'));
const recordRename = (op: string, a: readonly string[]) => op === 'rename' && path.basename(a[1] ?? '') === path.basename(pendingRecordPath(f.env));
const plan = async () => {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  return planned(f, draft('init', [install, editX], { packageManager: 'npm', reads: ['package-lock.json'] }));
};

// The per-user record's next rename into place fails once, while `when` holds (test input: a disk error, EIO).
async function failRecordWriteOnce<T>(when: () => boolean, run: () => Promise<T>): Promise<T> {
  const real = fsp.rename;
  let failed = false;
  fsp.rename = (async (from: string, to: string) => {
    if (!failed && path.basename(String(to)) === path.basename(pendingRecordPath(f.env)) && when()) {
      failed = true;
      throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
    }
    return real(from, to);
  }) as typeof fsp.rename;
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    fsp.rename = real;
    syncBuiltinESMExports();
  }
}

describe.skipIf(!posix)('U2-2: the per-user record write of an install\'s results fails once, after staging recorded them', { timeout: limit(60_000) }, () => {
  it('the in-process rollback restores the lockfile the install changed, and package.json', async () => {
    const p = await plan();
    const out = await failRecordWriteOnce(
      () => read('package-lock.json') === A,
      () => failure(applyPlan(f.root, applyOpts(f, p, { runner: writes(A).runner }))),
    );
    expect(out).toMatch(/^step 1 failed: .*EIO.*the plan was rolled back/);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([FIXTURE_LOCKFILE, 'x\n']);
  });
});

// Review 1, L02: the team saves a later step's file after the backups and before the install starts; the install changes
// only the lockfile, and the per-user record write of that result fails after staging recorded it.
describe.skipIf(!posix)('L02: an install result-write failure, with a team edit made before the install started', { timeout: limit(60_000) }, () => {
  it("the in-process rollback restores the lockfile and never writes over the team's file", async () => {
    const p = await plan();
    const real = fsp.rename;
    let edited = false;
    fsp.rename = (async (from: string, to: string) => {
      const out = await real(from, to);
      // test input: a second terminal saves docs/x.md once the begin has staged its copy of the steps (after the backups)
      if (!edited && String(to).endsWith(path.join('.izzy-ds', 'transaction.json'))) {
        edited = true;
        writeFileSync(at('docs/x.md'), 'team\n');
      }
      return out;
    }) as typeof fsp.rename;
    syncBuiltinESMExports();
    let out: string | null;
    try {
      out = await failRecordWriteOnce(
        () => read('package-lock.json') === A,
        () => failure(applyPlan(f.root, applyOpts(f, p, { runner: writes(A).runner }))),
      );
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect(edited).toBe(true);
    expect(out).toMatch(/^step 1 failed: .*EIO/);
    expect(read('docs/x.md'), "the team's save").toBe('team\n');
    expect(read('package-lock.json'), 'the lockfile the install changed').toBe(FIXTURE_LOCKFILE);
  });
});

describe.skipIf(!posix)('U3-2: a resumed install fails without changing the lockfile, after a stop between the two record writes', { timeout: limit(60_000) }, () => {
  it('the in-process rollback restores the lockfile the first launch left', async () => {
    const p = await plan();
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: writes(A).runner })), (op, a) => stepsRename(op, a) && read('package-lock.json') === A);
    expect(stop.stopped).toBe(true);
    const retry = fakeRunner(() => 1); // test input: the retried install exits 1, the lockfile as the first launch left it
    const out = await failure(applyPlan(f.root, applyOpts(f, p, { runner: retry.runner })));
    expect(out).toMatch(/^step 1 failed: .*the plan was rolled back/);
    expect(retry.calls).toEqual([['npm', 'install']]);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([FIXTURE_LOCKFILE, 'x\n']);
  });
});

describe.skipIf(!posix)('U2-3, U4-4: two attempts of one install leave different lockfiles', { timeout: limit(60_000) }, () => {
  it('a lockfile put back to the first attempt\'s bytes after the second was checkpointed is refused on resume', async () => {
    const p = await plan();
    // attempt 1 leaves A, records it in both copies, and stops before its checkpoint
    const first = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: writes(A).runner })), (op, a) => recordRename(op, a) && read('package-lock.json') === A);
    expect(first.stopped).toBe(true);
    // attempt 2 (the resume) leaves B, is checkpointed, and stops
    const second = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: writes(B).runner })), (op, a) => progressRename(op, a) && read('package-lock.json') === B);
    expect(second.stopped).toBe(true);
    writeFileSync(at('package-lock.json'), A); // test input: the developer puts the first attempt's lockfile back while stopped
    const resumed = fakeRunner();
    expect(await failure(applyPlan(f.root, applyOpts(f, p, { runner: resumed.runner })))).toBe(
      `package-lock.json no longer holds what the apply wrote to it before it was interrupted; run ${cliAt(f.root)} apply --rollback, then plan again`,
    );
    expect(resumed.calls).toEqual([]);
    expect(read('docs/x.md')).toBe('x\n');
  });

  it('an attempt that goes back to an earlier attempt\'s lockfile is that step\'s latest result, and the resume finishes', async () => {
    const p = await plan();
    const byRecord = (text: string) => (op: string, a: readonly string[]) => recordRename(op, a) && read('package-lock.json') === text;
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: writes(A).runner })), byRecord(A))).stopped).toBe(true);
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: writes(B).runner })), byRecord(B))).stopped).toBe(true);
    // attempt 3 leaves A again, is checkpointed, and stops
    const third = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: writes(A).runner })), (op, a) => progressRename(op, a) && read('package-lock.json') === A);
    expect(third.stopped).toBe(true);
    const resumed = fakeRunner();
    expect((await applyPlan(f.root, applyOpts(f, p, { runner: resumed.runner }))).status).toBe('applied');
    expect(resumed.calls).toEqual([]);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([A, 'x2\n']);
  });
});

// Review 1, L03: a retried install that leaves the lockfile as the developer restored it (the plan's base) is that step's
// latest result: the next resume accepts that lockfile, and refuses the first attempt's bytes put back.
describe.skipIf(!posix)('L03: a retry that leaves the restored lockfile unchanged, killed after its done checkpoint', { timeout: limit(60_000) }, () => {
  const retried = async () => {
    const p = await plan();
    // attempt 1 leaves A, records it in both copies, and stops before its checkpoint
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: writes(A).runner })), (op, a) => recordRename(op, a) && read('package-lock.json') === A)).stopped).toBe(true);
    writeFileSync(at('package-lock.json'), FIXTURE_LOCKFILE); // test input: the developer restores the approved base
    // attempt 2 succeeds without changing the lockfile, is checkpointed done, and stops
    let launched = false;
    const retry = fakeRunner(() => ((launched = true), 0));
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner: retry.runner })), (op, a) => launched && progressRename(op, a))).stopped).toBe(true);
    expect(retry.calls).toEqual([['npm', 'install']]);
    return p;
  };
  it('the next resume accepts the lockfile the successful attempt left, and finishes', async () => {
    const p = await retried();
    const resumed = fakeRunner();
    expect(await failure(applyPlan(f.root, applyOpts(f, p, { runner: resumed.runner })))).toBeNull();
    expect(resumed.calls).toEqual([]);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([FIXTURE_LOCKFILE, 'x2\n']);
  });
  it("the next resume refuses the first attempt's lockfile put back", async () => {
    const p = await retried();
    writeFileSync(at('package-lock.json'), A); // test input: the developer puts the first attempt's lockfile back
    const resumed = fakeRunner();
    expect(await failure(applyPlan(f.root, applyOpts(f, p, { runner: resumed.runner })))).toBe(
      `package-lock.json no longer holds what the apply wrote to it before it was interrupted; run ${cliAt(f.root)} apply --rollback, then plan again`,
    );
    expect(resumed.calls).toEqual([]);
  });
});
