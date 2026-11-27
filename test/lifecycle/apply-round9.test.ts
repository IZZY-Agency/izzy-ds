import fs, { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';

// Task 3, round 9 (task-3-round9.md), the round-8 re-reviewer's repros (r8-review/repros.md in the ledger). Every repo,
// folder, plan and file below is a test input. IR1 depends on inode reuse, so it is run in the Linux container too, on
// ext4 with birth time and on ext4 without (mkfs.ext4 -I 128).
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
const create = (p: string, c: string): ApplyStep => ({ kind: 'create', path: p, contents: c, owner: 'project' });
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const at = (rel: string) => path.join(f.root, rel);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const openInNewdir = (op: string, a: readonly string[]) => op === 'open' && (a[0] ?? '').includes(`${path.sep}newdir${path.sep}.izzy-tmp-`);
async function stopped(plan: Plan, match: (op: string, a: readonly string[]) => boolean, n = 1, runner = fakeRunner().runner): Promise<void> {
  const r = await stopAt(scope(), { n, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner })), match);
  expect(r.stopped).toBe(true);
}
const outcome = <T>(p: Promise<T>) => p.then((r) => r, (e: Error) => e);
// The team removes a folder and makes it again (rm -rf, then git checkout): Linux may give the new one the old inode.
function remake(rel: string, files: Record<string, string>): void {
  fs.rmSync(at(rel), { recursive: true });
  mkdirSync(at(rel));
  for (const [name, text] of Object.entries(files)) writeFileSync(at(`${rel}/${name}`), text);
}

describe.skipIf(process.platform === 'win32')('row 1: a placed folder whose birth time is later is another folder', () => {
  it('IR1: a resume never writes into the team folder that took a placed folder\'s inode, where birth time tells them apart', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n'), create('newdir/b.md', 'b\n')]));
    await stopped(plan, openInNewdir);
    const placed = lstatSync(at('newdir'), { bigint: true });
    await new Promise((r) => setTimeout(r, 20)); // a team is never as quick as a coarse file-system clock tick
    remake('newdir', { 'team.md': TEAM });
    const team = lstatSync(at('newdir'), { bigint: true });
    const r = await outcome(applyPlan(f.root, applyOpts(f, plan)));
    if (team.ino === placed.ino && team.birthtimeNs === 0n) {
      // the documented limit: with the inode reused and no birth time, nothing tells the team's folder from the apply's
      expect(r).toMatchObject({ status: 'applied' });
      expect(readdirSync(at('newdir')).sort()).toEqual(['a.md', 'b.md', 'team.md']);
      return;
    }
    expect((r as Error).message).toBe(
      "step 1 failed: its folder newdir isn't the one the apply created; izzy-ds writes nothing into it; the rollback is not finished: it restored nothing " +
        `but couldn't restore newdir: it isn't the folder the apply created; izzy-ds left it as it is; run ${cliAt(f.root)} apply --rollback`,
    );
    expect(readdirSync(at('newdir'))).toEqual(['team.md']);
    // the way out it names (round 10, row 1): the team's folder is kept and listed, and the rollback finishes
    expect(((await outcome(rollbackPending(f.root, f.env))) as Error).message).toBe(
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir: it isn't the folder the apply created; izzy-ds left it as it is.",
    );
    expect(readdirSync(at('newdir'))).toEqual(['team.md']);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('row 2: after a stop, the rollback decides what each path needs before it checks its folders', () => {
  const begun = async (steps: ApplyStep[]) => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', steps));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    return plan;
  };

  it('RB1: docs removed and checked out again, x.md as before: --rollback finishes, nothing to restore', async () => {
    await begun([editX]);
    remake('docs', { 'x.md': 'x\n' });
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('RB2: a plan that only creates docs/new/a.md, docs reset: --rollback finishes', async () => {
    await begun([create('docs/new/a.md', 'a\n')]);
    remake('docs', { 'x.md': 'x\n' });
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(readdirSync(at('docs'))).toEqual(['x.md']);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  // Changed in round 10 (row 1): this case used to refuse, naming `move docs away`. After a stop the rollback now finishes
  // in one run, keeping docs/x.md as it is and listing it with its copy from before the apply.
  it('a file that really needs reverting through a swapped docs is kept and listed with its copy, and the rollback finishes', async () => {
    const plan = await begun([editX]);
    const was = lstatSync(at('docs')).ino;
    remake('docs', { 'x.md': 'x2\n' }); // the apply's result, in a folder that isn't the one the apply wrote into
    if (lstatSync(at('docs')).ino === was) {
      // Linux gave the new docs the old inode: a begin-time folder is known by dev and ino alone, so it is reverted (the
      // documented limit, round 10, row 2)
      expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
      return;
    }
    const err = await outcome(rollbackPending(f.root, f.env));
    expect(err).toBeInstanceOf(ApplyError);
    const copy = backupPath(plan.digest, 'docs/x.md');
    expect((err as Error).message).toBe(
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/x.md: its folder docs isn't the one that was there when the apply began; " +
        `izzy-ds left it as it is. The version from before the apply is ${copy}. Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x2\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(readFileSync(at(copy), 'utf8')).toBe('x\n');
  });
});

describe.skipIf(process.platform === 'win32')('rows 3 and 4: what a run step leaves is recorded once its command exits, whatever its exit code', () => {
  it('RS1: a run step that changed docs/x.md and failed; a stop in the rollback; --rollback reverts docs/x.md', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install], { packageManager: 'npm' }));
    const xTemp = `${path.sep}docs${path.sep}${tempNameFor(plan.digest, 'file', 'docs/x.md')}`;
    const runner = fakeRunner(() => {
      writeFileSync(at('docs/x.md'), 'x2\nnpm reformatted this\n');
      return 1;
    }).runner;
    // the step's write is the first open of the temp name, the in-process rollback's restore the second
    await stopped(plan, (op, a) => op === 'open' && (a[0] ?? '').endsWith(xTemp), 2, runner);
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
  });

  it("TE1 (the documented limit): a team edit made while a run step runs counts as the run step's, and a rollback reverts it", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install, create('docs/y.md', 'y\n')], { packageManager: 'npm' }));
    const runner = fakeRunner(() => {
      writeFileSync(at('docs/x.md'), 'x2\nthe team edits while npm runs\n');
      return 0;
    }).runner;
    const yTemp = `${path.sep}docs${path.sep}${tempNameFor(plan.digest, 'file', 'docs/y.md')}`;
    await stopped(plan, (op, a) => op === 'open' && (a[0] ?? '').endsWith(yTemp), 1, runner);
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
  });

  it('the plan diff tells the developer not to edit files while a run step runs', async () => {
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm' }));
    expect(await renderPlanDiff(f.root, plan)).toContain(
      "$ npm install\n# install\n# don't edit files while it runs: izzy-ds counts every change made meanwhile as the command's\n",
    );
  });
});

describe.skipIf(process.platform === 'win32')('row 5: a team edit to a file the plan created is a conflict', () => {
  it('CE1: --rollback finishes, reverts the rest, keeps the edit and lists it', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), editX]));
    await beginTransaction(f.root, plan, f.env);
    for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
    writeFileSync(at('docs/new/a.md'), 'a\nthe team adds a line\n');
    const err = await outcome(rollbackPending(f.root, f.env));
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      'the rollback finished, but izzy-ds kept files that changed since the apply stopped: docs/new/a.md: changed since the apply stopped; ' +
        'izzy-ds kept your version (the apply had created it).',
    );
    expect((err as ApplyError).restored).toEqual(['docs/x.md']);
    expect(readFileSync(at('docs/new/a.md'), 'utf8')).toBe('a\nthe team adds a line\n');
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(existsSync(at(stagingDir(plan.digest)))).toBe(false); // nothing from before the apply to keep
  });
});
