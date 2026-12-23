// Codex re-check 3, group b: what counts as the apply's own state of a path. S1-6, S2-5, S3-5, S4-4: an install's
// recorded change of the lockfile is the apply's own on resume (a run step's results enter the resume history like a
// file step's). S2-2: a step's planned result is no evidence that the apply wrote it: only a step the checkpoint shows
// begun counts, in the process that applied and after a stop. Every repo, plan, lockfile and file below is a test input;
// a stop is stopAt's, as after a kill.
import { existsSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, backupPath } from '../../src/lifecycle/plan/journal.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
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
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
const editB: ApplyStep = { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'b2\n', description: 'edit b' };
const INSTALLED = '{ "lockfileVersion": 3, "packages": { "": { "name": "app" } } }\n'; // test input: what the install leaves
const failure = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
// a step's checkpoint once it is done (re-check 4, T2-2: not the mark written right before a file step's write)
const checkpointed = (op: string, a: readonly string[]) =>
  op === 'rename' && (a[1] ?? '').endsWith(path.join('.izzy-ds', 'progress.json')) && !(existsSync(a[0]!) && readFileSync(a[0]!, 'utf8').includes('"writing"'));
const progress = (digest: string) => JSON.parse(read(backupPath(digest, '.izzy-ds/progress.json'))!).done as number;

describe.skipIf(!posix)('S1-6, S2-5, S3-5, S4-4: an install that rewrote its lockfile, stopped after its checkpoint', { timeout: limit(60_000) }, () => {
  const installer = () => fakeRunner(async () => (writeFileSync(at('package-lock.json'), INSTALLED), 0));

  it('stopped before the next step: the resume accepts the lockfile the install left and never runs it again', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [install, editX], { packageManager: 'npm', reads: ['package-lock.json'] }));
    const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner: installer().runner })), (op, a) => op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', 'docs/x.md')));
    expect(stop.stopped).toBe(true);
    expect(progress(plan.digest)).toBe(1);
    expect(read('package-lock.json')).toBe(INSTALLED);
    const resumed = fakeRunner();
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner }))).status).toBe('applied');
    expect(resumed.calls).toEqual([]);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([INSTALLED, 'x2\n']);
  });

  it('stopped before the journal commit: the resume finishes', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install], { packageManager: 'npm', reads: ['package-lock.json'] }));
    const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner: installer().runner })), (op, a) => op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', JOURNAL_PATH)) && read(backupPath(plan.digest, '.izzy-ds/progress.json')) !== null);
    expect(stop.stopped).toBe(true);
    expect(progress(plan.digest)).toBe(2);
    const resumed = fakeRunner();
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner }))).status).toBe('applied');
    expect(resumed.calls).toEqual([]);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([INSTALLED, 'x2\n']);
  });

  it('an install that never started: a lockfile changed meanwhile is still stale', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install], { packageManager: 'npm', reads: ['package-lock.json'] }));
    // stopped before the install: right after step 1's checkpoint
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: installer().runner })), checkpointed);
    expect(stop.stopped).toBe(true);
    expect(progress(plan.digest)).toBe(1);
    writeFileSync(at('package-lock.json'), INSTALLED); // test input: the team's own install while it is stopped
    const resumed = fakeRunner();
    expect(await failure(applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner })))).toBe(
      `package-lock.json changed while the apply was interrupted; run ${cliAt(f.root)} apply --rollback, then plan again`,
    );
    expect(resumed.calls).toEqual([]);
  });
});

describe.skipIf(!posix)("S2-2: a later step's planned result is no evidence the apply wrote it", { timeout: limit(60_000) }, () => {
  it("in the process that applied: the team's save of step 3's own planned bytes stays", async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const plan = await planned(f, draft('init', [editA, install, editB], { packageManager: 'npm', reads: ['package-lock.json'] }));
    const fsp = (await import('node:fs')).promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    let saved = false;
    fsp.rename = async (a: string, b: string) => {
      await real(a, b);
      if (!saved && b === at('docs/a.md')) {
        saved = true;
        writeFileSync(at('docs/b.md'), 'b2\n'); // the team saves step 3's planned result before step 3 runs
        rmSync(at('package-lock.json')); // so the install is refused before it starts
      }
    };
    syncBuiltinESMExports();
    const run = fakeRunner();
    let said: string | null;
    try {
      said = await failure(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })));
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect(saved).toBe(true);
    expect(said).toMatch(/couldn't restore docs\/b\.md: it changed while izzy-ds was applying the plan, and izzy-ds never wrote it/);
    expect(run.calls).toEqual([]);
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['a\n', 'b2\n']);
  });

  it("after a stop: --rollback keeps the team's save of a step that never began, naming it", async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const plan = await planned(f, draft('init', [editA, install, editB], { packageManager: 'npm', reads: ['package-lock.json'] }));
    // stopped right after step 1's checkpoint, before the install
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), checkpointed);
    expect(stop.stopped).toBe(true);
    expect(progress(plan.digest)).toBe(1);
    writeFileSync(at('docs/b.md'), 'b2\n'); // test input: the team saves step 3's planned bytes while it is stopped
    const notes: string[] = [];
    await rollbackPending(f.root, f.env, { note: (s) => notes.push(s) }).catch((e: Error) => notes.push(e.message));
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['a\n', 'b2\n']);
    expect(notes.join('\n')).toMatch(/docs\/b\.md/);
  });
});
