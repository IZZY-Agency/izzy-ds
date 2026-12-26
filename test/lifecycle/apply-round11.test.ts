import { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { toUndo } from './helpers/rollback-rule.js';
import { cliAt } from './helpers/printed.js';

// Task 3, round 11 (task-3-round11.md), the round-10 re-reviewer's repros (r10-review/repros.md in the ledger). Every repo,
// folder, plan, record and file below is a test input. Row 1: a resume needs every staged copy, and the rollback a refused
// resume names finishes. Row 3: a rollback writes its kept list durably before it clears the journal, and a stop anywhere
// in its clean-up is finished by the next --rollback, which reports the same list. Rows 5 and 6: the branches with no test,
// and the way out printed once. Rows 2 and 4 (real root) are in apply-sudo.test.ts; row 7 is in kill-sweep.test.ts.
let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
});
afterEach(async () => {
  undo();
  await dropFixture(f);
});
const TEAM = "the team's file\n";
const D = '.claude/skills/izzy-ds';
const OLD = 'old playbook\n';
const MANIFEST = { version: 1 as const, kit: '0.0.0', files: {}, blocks: {} };
const create = (p: string, c: string): ApplyStep => ({ kind: 'create', path: p, contents: c, owner: 'project' });
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const editY: ApplyStep = { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y2\n', description: 'edit' };
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const delOld: ApplyStep = { kind: 'delete', path: `${D}/old.md`, digest: sha256(OLD), description: 'retired' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => readFileSync(at(rel), 'utf8');
const outcome = <T>(p: Promise<T>) => p.then((r) => r, (e: Error) => e);
const message = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const pending = async () => (await loadJournal(f.root)).pending;
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const records = () => (existsSync(pendingRecordPath(f.env)) ? (JSON.parse(readFileSync(pendingRecordPath(f.env), 'utf8')) as { transactions: Record<string, unknown> }).transactions : {});

// The way out a refused resume names (row 1): only `run izzy-ds apply --rollback`.
const resumeRefusal = (what: string) => `${what}; izzy-ds resumes an apply only while it can still undo it, so it changed nothing; run ${cliAt(f.root)} apply --rollback`;
const badCopy = (copy: string, p: string) => `${copy} doesn't hold the copy izzy-ds made of ${p} before applying`;
// One kept entry, as the rollback lists it (round 10).
const kept = (p: string, why: string, copy: string | null = null) => `${p}: ${why}; izzy-ds left it as it is${copy === null ? '' : `. The version from before the apply is ${copy}`}`;
const finished = (plan: Plan, items: string[], copies: boolean) =>
  `the rollback finished, but izzy-ds kept what it couldn't safely undo: ${items.join('. ')}${copies ? `. Delete ${stagingDir(plan.digest)} once you no longer need it.` : '.'}`;
// Issue #224: docs/new/a.md with a link in place of the folder the apply made: not looked at, and kept.
const linked = () =>
  kept('docs/new/a.md', `it now resolves to docs/new-real/a.md, not to the folder it was in when the apply began (through the symlink docs/new, which leads to ${realpathSync.native(at('docs/new-real'))})`) + toUndo('docs/new/a.md');
// The refusal of an apply while a stopped rollback's clean-up is unfinished (row 3).
const unfinished = (plan: Plan) => `the rollback of the apply ${plan.digest} stopped before it finished; run ${cliAt(f.root)} apply --rollback`;

describe.skipIf(process.platform === 'win32')('row 1: a resume needs every staged copy; the rollback it names finishes', () => {
  // A transaction begun (its copies staged, the record and the journal written) and killed before any step wrote.
  async function begun(steps: ApplyStep[] = [editX, install]): Promise<Plan> {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await saveManifest(f.root, MANIFEST);
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    await beginTransaction(f.root, plan, f.env);
    return plan;
  }
  // The resume, with a run step that fails: nothing may be written before it refuses, and the command never runs.
  async function resumeRefused(plan: Plan, expected: string): Promise<void> {
    const runner = fakeRunner(() => 1);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan, { consented: true, runner: runner.runner }))))).toBe(expected);
    expect(runner.calls).toEqual([]);
  }
  // A fresh plan and apply, once the rollback finished: the team's repo works as before.
  async function freshApply(steps: ApplyStep[], check: () => void): Promise<void> {
    const plan = await planned(f, draft(steps.some((s) => s.kind === 'delete') ? 'update' : 'init', steps, { packageManager: 'npm' }));
    expect(await applyPlan(f.root, applyOpts(f, plan, { consented: true }))).toMatchObject({ status: 'applied' });
    check();
    expect(await pending()).toBeNull();
  }
  const aside = (rel: string) => path.join(f.home, `aside-${path.basename(rel)}`);
  const linkAway = (rel: string) => {
    renameSync(at(rel), aside(rel));
    symlinkSync(aside(rel), at(rel));
    return realpathSync.native(aside(rel));
  };
  const putBack = (rel: string) => {
    rmSync(at(rel));
    renameSync(aside(rel), at(rel));
  };

  it("I-1: staging removed after begin; the resume of a delete refuses before writing, --rollback finishes, a fresh plan applies", async () => {
    await writeRepoFile(f.root, `${D}/old.md`, OLD);
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [`${D}/old.md`]: { digest: sha256(OLD), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
    const plan = await planned(f, draft('update', [delOld, install], { packageManager: 'npm' }));
    await beginTransaction(f.root, plan, f.env); // killed right after begin
    rmSync(at(stagingDir(plan.digest)), { recursive: true }); // the team removes .izzy-ds/staging (it is gitignored)
    await resumeRefused(plan, resumeRefusal(badCopy(backupPath(plan.digest, `${D}/old.md`), `${D}/old.md`)));
    expect(read(`${D}/old.md`)).toBe(OLD);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(read(`${D}/old.md`)).toBe(OLD);
    expect(await pending()).toBeNull();
    await freshApply([delOld, install], () => expect(existsSync(at(`${D}/old.md`))).toBe(false));
  });

  // Each way a staging folder breaks after begin, the resume first: every way out it names is followed until the rollback
  // finishes, docs/x.md holds its version from before the apply all along, and a fresh plan then applies.
  const cases: { name: string; fault: (plan: Plan) => void; ways: (plan: Plan) => { message: string; fix: () => void }[] }[] = [
    {
      name: "staging removed (I-1's edited docs/x.md variant)",
      fault: (plan) => rmSync(at(stagingDir(plan.digest)), { recursive: true }),
      ways: (plan) => [{ message: resumeRefusal(badCopy(backupPath(plan.digest, 'docs/x.md'), 'docs/x.md')), fix: () => undefined }],
    },
    {
      name: 'the staging folder is a link',
      fault: () => void linkAway('.izzy-ds/staging'),
      ways: (plan) => [
        { message: '.izzy-ds/staging is a symlink; izzy-ds keeps its staging copies only in a real folder: remove the link, then re-run', fix: () => rmSync(at('.izzy-ds/staging')) },
        { message: resumeRefusal(badCopy(backupPath(plan.digest, 'docs/x.md'), 'docs/x.md')), fix: () => undefined },
      ],
    },
    {
      name: "the staging folder is a file (round 10's way out)",
      fault: () => {
        renameSync(at('.izzy-ds/staging'), aside('.izzy-ds/staging'));
        writeFileSync(at('.izzy-ds/staging'), TEAM);
      },
      ways: (plan) => [
        { message: '.izzy-ds/staging is not a folder; izzy-ds keeps its staging copies only in a real folder: remove it, then re-run', fix: () => rmSync(at('.izzy-ds/staging')) },
        { message: resumeRefusal(badCopy(backupPath(plan.digest, 'docs/x.md'), 'docs/x.md')), fix: () => undefined },
      ],
    },
    {
      name: 'a staged copy is a link',
      fault: (plan) => void linkAway(backupPath(plan.digest, 'docs/x.md')),
      ways: (plan) => {
        const copy = backupPath(plan.digest, 'docs/x.md');
        return [{ message: `${copy} is a link to ${realpathSync.native(aside(copy))}; restore it, then run ${cliAt(f.root)} apply --rollback`, fix: () => putBack(copy) }];
      },
    },
    {
      name: 'a staged copy is edited',
      fault: (plan) => writeFileSync(at(backupPath(plan.digest, 'docs/x.md')), 'planted\n'),
      ways: (plan) => [{ message: resumeRefusal(badCopy(backupPath(plan.digest, 'docs/x.md'), 'docs/x.md')), fix: () => undefined }],
    },
    {
      name: 'a staged copy is gone',
      fault: (plan) => rmSync(at(backupPath(plan.digest, 'docs/x.md'))),
      ways: (plan) => [{ message: resumeRefusal(badCopy(backupPath(plan.digest, 'docs/x.md'), 'docs/x.md')), fix: () => undefined }],
    },
    {
      name: "the manifest's staged copy is a link",
      fault: (plan) => void linkAway(backupPath(plan.digest, MANIFEST_PATH)),
      ways: (plan) => {
        const copy = backupPath(plan.digest, MANIFEST_PATH);
        return [{ message: `${copy} is a link to ${realpathSync.native(aside(copy))}; restore it, then run ${cliAt(f.root)} apply --rollback`, fix: () => putBack(copy) }];
      },
    },
    {
      name: "the manifest's staged copy is edited",
      fault: (plan) => writeFileSync(at(backupPath(plan.digest, MANIFEST_PATH)), 'planted\n'),
      ways: (plan) => [{ message: resumeRefusal(badCopy(backupPath(plan.digest, MANIFEST_PATH), MANIFEST_PATH)), fix: () => undefined }],
    },
    {
      name: "the manifest's staged copy is removed",
      fault: (plan) => rmSync(at(backupPath(plan.digest, MANIFEST_PATH))),
      ways: (plan) => [{ message: resumeRefusal(badCopy(backupPath(plan.digest, MANIFEST_PATH), MANIFEST_PATH)), fix: () => undefined }],
    },
  ];
  for (const c of cases) {
    it(`after begin, ${c.name}: the resume refuses before writing; each way out is followed to a finished rollback`, async () => {
      const plan = await begun();
      const manifest = read(MANIFEST_PATH);
      c.fault(plan);
      const ways = c.ways(plan);
      // the first message comes from the resume, and "re-run" means the resume again; the last way out is --rollback
      for (const [i, way] of ways.entries()) {
        await resumeRefused(plan, way.message);
        expect(read('docs/x.md')).toBe('x\n');
        way.fix();
        if (i === ways.length - 1) expect(await rollbackPending(f.root, f.env)).toEqual([]);
      }
      expect(read('docs/x.md')).toBe('x\n');
      expect(read(MANIFEST_PATH)).toBe(manifest);
      expect(await pending()).toBeNull();
      await freshApply([editX, install], () => expect(read('docs/x.md')).toBe('x2\n'));
    });
  }

  // A run stopped after its first step wrote docs/x.md: a resume refusal names --rollback, and the rollback's own refusal
  // (round 10: restore the file by hand) finishes it.
  async function stoppedAfterEdit(): Promise<Plan> {
    const plan = await begun();
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    return plan;
  }
  // Round 12, row 2 changes the last step: the rollback no longer asks for the file to be restored by hand; it keeps the
  // apply's docs/x.md (its copy is gone with the staging folder), lists it, and finishes.
  it('resumed after a step wrote, the staging folder is a file: remove it, re-run, then --rollback keeps docs/x.md and finishes', async () => {
    const plan = await stoppedAfterEdit();
    renameSync(at('.izzy-ds/staging'), aside('.izzy-ds/staging'));
    writeFileSync(at('.izzy-ds/staging'), TEAM);
    const copy = backupPath(plan.digest, 'docs/x.md');
    await resumeRefused(plan, '.izzy-ds/staging is not a folder; izzy-ds keeps its staging copies only in a real folder: remove it, then re-run');
    rmSync(at('.izzy-ds/staging'));
    await resumeRefused(plan, resumeRefusal(badCopy(copy, 'docs/x.md')));
    expect(read('docs/x.md')).toBe('x2\n'); // the step's result, as the stop left it
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [kept('docs/x.md', 'its copy from before the apply is gone')], false));
    expect(read('docs/x.md')).toBe('x2\n');
    expect(await pending()).toBeNull();
  });

  it("resumed after a step wrote, the manifest's staged copy is edited: the resume refuses; --rollback finishes", async () => {
    const plan = await stoppedAfterEdit();
    writeFileSync(at(backupPath(plan.digest, MANIFEST_PATH)), 'planted\n');
    await resumeRefused(plan, resumeRefusal(badCopy(backupPath(plan.digest, MANIFEST_PATH), MANIFEST_PATH)));
    // the manifest still holds its version from before the apply (the apply saves it last), so it needs no copy
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(read('docs/x.md')).toBe('x\n');
    expect(await pending()).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('row 6: the way out is printed once', () => {
  // Round 12, row 2: the copy a run step removed no longer makes the rollback refuse; it lists docs/x.md, and the way out is
  // named once. That --rollback keeps the file and finishes.
  it("a rollback that finds a staged copy a run step removed names its way out once; following it finishes", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install], { packageManager: 'npm' }));
    const copy = backupPath(plan.digest, 'docs/x.md');
    const runner = fakeRunner(() => {
      rmSync(at(copy)); // test input: the command removes the staged copy, then fails
      return 1;
    }).runner;
    const r = message(await outcome(applyPlan(f.root, applyOpts(f, plan, { runner }))));
    expect(r).toBe(
      'step 2 failed: npm install exited with code 1; the rollback is not finished: it restored nothing but couldn\'t restore docs/x.md: its copy from before ' +
        `the apply is gone; run ${cliAt(f.root)} apply --rollback`,
    );
    expect(r.split(`run ${cliAt(f.root)} apply --rollback`).length - 1).toBe(1);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [kept('docs/x.md', 'its copy from before the apply is gone')], false));
    expect(await pending()).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('row 3: a rollback stopped in its clean-up keeps its kept list', () => {
  // M-1's repro: a run stopped after it deleted old.md, then the team removes the empty kit folder.
  async function m1(): Promise<{ plan: Plan; expected: string }> {
    await writeRepoFile(f.root, `${D}/old.md`, OLD);
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [`${D}/old.md`]: { digest: sha256(OLD), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
    const plan = await planned(f, draft('update', [delOld]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan, { consented: true }));
    fs.rmdirSync(at(D));
    return { plan, expected: finished(plan, [kept(`${D}/old.md`, `its folder ${D} is gone`, backupPath(plan.digest, `${D}/old.md`))], true) };
  }
  // the journal saved (renamed into place) or removed (a transaction that made it removes it once it is over)
  const journalSaved = (op: string, a: readonly string[]) =>
    (op === 'rename' && (a[1] ?? '').endsWith(path.join('.izzy-ds', 'journal.json'))) || (op === 'unlink' && (a[0] ?? '').endsWith(path.join('.izzy-ds', 'journal.json')));
  const stops: [string, { n: number; after: boolean }, (op: string, a: readonly string[]) => boolean][] = [
    // the first journal save marks it rolling back; the second clears `pending`
    ['right after the journal is cleared', { n: 2, after: true }, journalSaved],
    ["right before the sweep's rmdir of .izzy-ds/staging (M-1's repro)", { n: 1, after: false }, (op, a) => op === 'rmdir' && (a[0] ?? '').endsWith(path.join('.izzy-ds', 'staging'))],
    ['right before the record is dropped', { n: 1, after: false }, (op, a) => op === 'unlink' && (a[0] ?? '').endsWith(`${path.sep}pending.json`)],
  ];
  for (const [where, point, match] of stops) {
    it(`M-1: stopped ${where}; the next --rollback reports the same kept list and finishes`, async () => {
      const { plan, expected } = await m1();
      const r = await stopAt(scope(), point, () => rollbackPending(f.root, f.env), match);
      expect(r.stopped).toBe(true);
      expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(expected);
      expect(read(backupPath(plan.digest, `${D}/old.md`))).toBe(OLD);
      expect(await pending()).toBeNull();
      expect(records()).toEqual({});
      expect(await rollbackPending(f.root, f.env)).toEqual([]); // done: the kept staging folder stays for the team
      expect(existsSync(at(backupPath(plan.digest, '.izzy-ds/kept.txt')))).toBe(true);
    });
  }

  it('M-1: an apply after the stop refuses before writing, naming only --rollback, until the clean-up is done', async () => {
    const { plan, expected } = await m1();
    expect((await stopAt(scope(), { n: 2, after: true }, () => rollbackPending(f.root, f.env), journalSaved)).stopped).toBe(true);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan, { consented: true }))))).toBe(unfinished(plan));
    expect(message(await outcome(beginTransaction(f.root, plan, f.env)))).toBe(unfinished(plan)); // never a fresh transaction over it
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(expected);
    // done: the apply goes on to its own checks (old.md is gone with its folder, so this plan is stale)
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan, { consented: true }))))).toBe(
      `the plan is stale: ${D}/old.md changed after the plan was made; re-run the command that made it`,
    );
  });

  // The reviewer's 25-run case: a rollback that kept a team link at a folder the apply created, stopped between clearing the
  // journal and dropping the record. The apply that followed started a fresh transaction and wrote through the link.
  it("M-1's link case: an apply after the stop writes nothing through the team's link; --rollback reports it kept", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), editX]));
    await beginTransaction(f.root, plan, f.env);
    for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
    rmSync(at('docs/new'), { recursive: true });
    mkdirSync(at('docs/new-real'));
    symlinkSync('new-real', at('docs/new'));
    expect((await stopAt(scope(), { n: 2, after: true }, () => rollbackPending(f.root, f.env), journalSaved)).stopped).toBe(true);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(unfinished(plan));
    expect(existsSync(at('docs/new-real/a.md'))).toBe(false);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [linked(), kept('docs/new', "it isn't the folder the apply created")], false));
    expect(existsSync(at('docs/new-real/a.md'))).toBe(false);
    expect(read('docs/x.md')).toBe('x\n');
    expect(await pending()).toBeNull();
  });

  // The same link case stopped right before the record is dropped: its staging folder (no kept copy) is swept by then, and
  // the next --rollback still reports the list, from the record.
  it("M-1's link case, stopped right before the record is dropped: the list is reported though staging is swept", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), editX]));
    await beginTransaction(f.root, plan, f.env);
    for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
    rmSync(at('docs/new'), { recursive: true });
    mkdirSync(at('docs/new-real'));
    symlinkSync('new-real', at('docs/new'));
    const drop = (op: string, a: readonly string[]) => op === 'unlink' && (a[0] ?? '').endsWith(`${path.sep}pending.json`);
    expect((await stopAt(scope(), { n: 1, after: false }, () => rollbackPending(f.root, f.env), drop)).stopped).toBe(true);
    expect(existsSync(at(stagingDir(plan.digest)))).toBe(false);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [linked(), kept('docs/new', "it isn't the folder the apply created")], false));
    expect(records()).toEqual({});
  });

  // A run stopped after two edits; the team then edits docs/x.md, which the rollback keeps, and it restores docs/y.md.
  async function twoEdits(): Promise<{ plan: Plan; expected: string; gone: string }> {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [editX, editY]));
    await beginTransaction(f.root, plan, f.env);
    for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
    writeFileSync(at('docs/x.md'), 'x2\nthe team adds a line\n');
    const copy = backupPath(plan.digest, 'docs/x.md');
    const expected =
      `the rollback finished, but izzy-ds kept files that changed since the apply stopped: docs/x.md: changed since the apply stopped; izzy-ds kept your version. ` +
      `The version from before the apply is ${copy}. Delete ${stagingDir(plan.digest)} once you no longer need it.`;
    // round 12, row 8: once the staging folder is gone, the list says so and names no folder to delete
    const gone =
      'the rollback finished, but izzy-ds kept files that changed since the apply stopped: docs/x.md: changed since the apply stopped; izzy-ds kept your version. ' +
      'Its copy from before the apply is gone.';
    return { plan, expected, gone };
  }
  const keptNoteOpened = (plan: Plan) => (op: string, a: readonly string[]) => op === 'open' && (a[0] ?? '').endsWith(tempNameFor(plan.digest, 'file', backupPath(plan.digest, '.izzy-ds/kept.txt')));

  it('a rollback stopped in its clean-up finishes only the clean-up: what it restored is never restored again', async () => {
    const { plan, expected } = await twoEdits();
    expect((await stopAt(scope(), { n: 2, after: true }, () => rollbackPending(f.root, f.env), journalSaved)).stopped).toBe(true);
    expect(read('docs/y.md')).toBe('y\n');
    writeFileSync(at('docs/y.md'), 'y2\n'); // the team's own change since, which happens to hold the apply's bytes
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(expected);
    expect(read('docs/y.md')).toBe('y2\n');
    void plan;
  });

  it('stopped before kept.txt, then the team deletes the staging folder: the list is reported and staging is never made again', async () => {
    const { plan, gone } = await twoEdits();
    expect((await stopAt(scope(), { n: 1, after: false }, () => rollbackPending(f.root, f.env), keptNoteOpened(plan))).stopped).toBe(true);
    rmSync(at('.izzy-ds/staging'), { recursive: true });
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(gone); // round 12, row 8: its copy is gone
    expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
    expect(records()).toEqual({});
  });

  it("stopped before kept.txt, then staging is a link into the team's folder: nothing is written through it, and its way out finishes", async () => {
    const { plan, gone } = await twoEdits();
    expect((await stopAt(scope(), { n: 1, after: false }, () => rollbackPending(f.root, f.env), keptNoteOpened(plan))).stopped).toBe(true);
    renameSync(at('.izzy-ds/staging'), at('docs/stage'));
    symlinkSync(path.join('..', 'docs', 'stage'), at('.izzy-ds/staging'));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      '.izzy-ds/staging is a symlink; izzy-ds keeps its staging copies only in a real folder: remove the link, then re-run',
    );
    expect(existsSync(at(`docs/stage/${path.basename(stagingDir(plan.digest))}/.izzy-ds/kept.txt`))).toBe(false);
    rmSync(at('.izzy-ds/staging'));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(gone); // round 12, row 8: the copies went with the link
    expect(records()).toEqual({});
  });

  // Every kind of kept item: a team edit with its copy, a created file the team changed (no copy), and a folder kept as it
  // is. kept.txt lists them all (round 10's listed only those with a copy), in the rollback's order.
  it('kept.txt lists every kept item, created-file conflicts and kept folders included', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), editX, editY, create('newdir/b.md', 'b\n')]));
    await beginTransaction(f.root, plan, f.env);
    for (const i of [0, 1, 2]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
    writeFileSync(at('docs/new/a.md'), 'a\nthe team adds a line\n');
    writeFileSync(at('docs/x.md'), 'x2\nthe team adds a line\n');
    mkdirSync(at('newdir'));
    writeFileSync(at('newdir/team.md'), TEAM);
    const copy = backupPath(plan.digest, 'docs/x.md');
    const lines: Record<string, string> = {
      'docs/new/a.md': 'docs/new/a.md: changed since the apply stopped; izzy-ds kept your version (the apply had created it)',
      'docs/x.md': `docs/x.md: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${copy}`,
    };
    const items = [
      ...Object.keys(plan.base).flatMap((p) => (Object.hasOwn(lines, p) ? [lines[p]!] : [])),
      kept('newdir', "it wasn't there when the apply began, and izzy-ds has no record of making it; it holds files izzy-ds never wrote"),
    ];
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      `the rollback finished, but izzy-ds kept what it couldn't safely undo: ${items.join('. ')}. Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect(read('docs/y.md')).toBe('y\n');
    expect(read(backupPath(plan.digest, '.izzy-ds/kept.txt'))).toBe(
      `izzy-ds left these as they are when it rolled back an apply that had stopped; delete ${stagingDir(plan.digest)} once you no longer need the versions ` +
        `from before the apply\n${items.map((i) => `- ${i}\n`).join('')}`,
    );
  });
});

describe.skipIf(process.platform === 'win32')('row 5: the branches with no test (O2, O5, O6; O8 is the kept.txt test above)', () => {
  // A run stopped after its one step edited docs/x.md (x to x2), with a manifest staged.
  async function base(): Promise<Plan> {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await saveManifest(f.root, MANIFEST);
    const plan = await planned(f, draft('init', [editX]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    return plan;
  }
  const teamEdit = 'x2\nthe team adds a line\n';
  const keptEdit = (plan: Plan) =>
    `the rollback finished, but izzy-ds kept files that changed since the apply stopped: docs/x.md: changed since the apply stopped; izzy-ds kept your version. ` +
    `The version from before the apply is ${backupPath(plan.digest, 'docs/x.md')}. Delete ${stagingDir(plan.digest)} once you no longer need it.`;

  it("O2: the journal is gone and the team edited docs/x.md; --rollback from the record keeps the team's edit", async () => {
    const plan = await base();
    rmSync(at(JOURNAL_PATH)); // the transaction's `pending` is lost; the per-user record still has it
    writeFileSync(at('docs/x.md'), teamEdit);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptEdit(plan));
    expect(read('docs/x.md')).toBe(teamEdit);
    expect(records()).toEqual({});
  });

  // Round 12, row 2 changes the outcome: no refusal; the file is kept as it is, listed with the reason, and never deleted.
  it("O5: a record whose copy is null for a file that existed deletes nothing: the file is kept with the reason", async () => {
    const plan = await base();
    // test input: the record and the journal both say docs/x.md has no copy, while the record's base says it existed
    const file = pendingRecordPath(f.env);
    const rec = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { backups: Record<string, string | null> }> };
    for (const t of Object.values(rec.transactions)) t.backups['docs/x.md'] = null;
    writeFileSync(file, JSON.stringify(rec));
    const journal = JSON.parse(read(JOURNAL_PATH)) as { pending: { backups: Record<string, string | null> } };
    journal.pending.backups['docs/x.md'] = null;
    writeFileSync(at(JOURNAL_PATH), JSON.stringify(journal));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [kept('docs/x.md', 'izzy-ds made no copy of it before the apply')], false));
    expect(read('docs/x.md')).toBe('x2\n'); // never deleted as a file the apply created
    expect(await pending()).toBeNull();
  });

  it("O6: a path unreadable at first (a FIFO) that the team then turns into its edit is decided once read: kept, never reverted", async () => {
    const plan = await base();
    const leaf = path.join(realpathSync.native(f.root), 'docs', 'x.md');
    rmSync(leaf);
    expect(spawnSync('mkfifo', [leaf]).status).toBe(0); // test input: a FIFO the first read refuses
    // the team's edit lands between the rollback's first read and its checks of the path (its lstat of the path itself)
    const fsp = (await import('node:fs')).promises as unknown as { lstat: (...a: unknown[]) => Promise<unknown> };
    const real = fsp.lstat;
    let swapped = false;
    fsp.lstat = async (...args: unknown[]) => {
      if (!swapped && args[0] === leaf) {
        swapped = true;
        rmSync(leaf);
        writeFileSync(leaf, teamEdit);
      }
      return real(...args);
    };
    syncBuiltinESMExports();
    try {
      expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptEdit(plan));
    } finally {
      fsp.lstat = real;
      syncBuiltinESMExports();
    }
    expect(swapped).toBe(true);
    expect(read('docs/x.md')).toBe(teamEdit);
  });
});

// So the module's ApplyError import stays used where a test asserts an instance.
void ApplyError;
