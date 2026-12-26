import { spawnSync } from 'node:child_process';
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, adoptPending, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import { PLAN_DIFF_PATH, PLAN_PATH, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, checkUserStateFile, ensureUserStateDir, pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { toUndo } from './helpers/rollback-rule.js';
import { WITHOUT_MANIFEST, cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';

// Task 3, round 10 (task-3-round10.md), the round-9 re-reviewer's repros (r9-review/repros.md in the ledger). Every repo,
// folder, plan, lock and file below is a test input. After a stop, `--rollback` always finishes in one run: what it can't
// safely undo is kept, listed with its reason and its copy from before the apply, and never touched. The tests that
// depend on inode reuse (P2 remade, row 2, row 3) pass on either outcome and assert which one happened; they are run in
// the Linux container too, on ext4 with birth time and on ext4 without (mkfs.ext4 -I 128).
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
const NEW = 'new playbook\n';
const create = (p: string, c: string): ApplyStep => ({ kind: 'create', path: p, contents: c, owner: 'project' });
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const delOld: ApplyStep = { kind: 'delete', path: `${D}/old.md`, digest: sha256(OLD), description: 'retired' };
const addNew: ApplyStep = { kind: 'create', path: `${D}/new.md`, contents: NEW, owner: 'kit', source: 'skills/izzy-ds/new.md' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => readFileSync(at(rel), 'utf8');
const outcome = <T>(p: Promise<T>) => p.then((r) => r, (e: Error) => e);
const message = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pending = async () => (await loadJournal(f.root)).pending;

// One kept entry, as the rollback lists it: `<path>: <why>; izzy-ds left it as it is[. The version from before the apply is <copy>]`.
const kept = (p: string, why: string, copy: string | null = null) => `${p}: ${why}; izzy-ds left it as it is${copy === null ? '' : `. The version from before the apply is ${copy}`}`;
const finished = (plan: Plan, items: string[], copies: boolean) =>
  `the rollback finished, but izzy-ds kept what it couldn't safely undo: ${items.join('. ')}${copies ? `. Delete ${stagingDir(plan.digest)} once you no longer need it.` : '.'}`;
const UNRECORDED = "it wasn't there when the apply began, and izzy-ds has no record of making it";

// A kit folder holding old.md (in the manifest) and, with `team`, the team's own team.md.
async function kitPlan(steps: ApplyStep[], team = false): Promise<Plan> {
  await writeRepoFile(f.root, `${D}/old.md`, OLD);
  if (team) await writeRepoFile(f.root, `${D}/team.md`, TEAM);
  await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [`${D}/old.md`]: { digest: sha256(OLD), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
  return planned(f, draft('update', steps));
}
// A run killed after `n` steps wrote their files, before the journal recorded them done.
async function stoppedAfter(plan: Plan, n: number): Promise<void> {
  await beginTransaction(f.root, plan, f.env);
  for (let i = 0; i < n; i++) await applyStepAt(f.root, plan, i, applyOpts(f, plan, { consented: true }));
}
// The team removes a folder and makes it again with the same files (cp -r aside, rm -rf, cp -r back): Linux may give the
// new one the old inode.
function remakeByCopy(rel: string): void {
  fs.cpSync(at(rel), at(`${rel}-aside`), { recursive: true });
  rmSync(at(rel), { recursive: true });
  fs.cpSync(at(`${rel}-aside`), at(rel), { recursive: true });
  rmSync(at(`${rel}-aside`), { recursive: true });
}

describe.skipIf(process.platform === 'win32')('row 1: after a stop, --rollback finishes in one run, keeping what it cannot safely undo', () => {
  it("I-1: a deleted kit file whose folder the team removed is kept and listed with its copy; nothing is made again", async () => {
    const plan = await kitPlan([delOld]);
    await stoppedAfter(plan, 1);
    fs.rmdirSync(at(D)); // the team removes the now-empty folder (git clean -fd)
    const copy = backupPath(plan.digest, `${D}/old.md`);
    const r = await outcome(rollbackPending(f.root, f.env));
    expect(r).toBeInstanceOf(ApplyError);
    expect(message(r)).toBe(finished(plan, [kept(`${D}/old.md`, `its folder ${D} is gone`, copy)], true));
    expect(existsSync(at(D))).toBe(false);
    expect(read(copy)).toBe(OLD);
    expect(await pending()).toBeNull();
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
  });

  it('I-1, resumed: the apply finishes, since the deleted file is gone as the plan meant', async () => {
    const plan = await kitPlan([delOld]);
    await stoppedAfter(plan, 1);
    fs.rmdirSync(at(D));
    expect(await applyPlan(f.root, applyOpts(f, plan, { consented: true }))).toMatchObject({ status: 'applied' });
    expect(await pending()).toBeNull();
  });

  // P2: a kit update that deletes old.md and creates new.md in an existing kit folder, stopped after its first step or
  // after both; then the team moves the kit folder one of five ways.
  const ACTIONS = ['renamed', 'removed', 'case-renamed', 'linked', 'remade'] as const;
  type Action = (typeof ACTIONS)[number];
  // where the team's folder is after the action (null: removed), and what the run can tell about the file system
  function move(action: Action): { team: string | null; folds: boolean; reused: boolean } {
    const ino = lstatSync(at(D)).ino;
    switch (action) {
      case 'renamed':
        renameSync(at(D), at(`${D}-team`));
        return { team: `${D}-team`, folds: false, reused: false };
      case 'removed':
        rmSync(at(D), { recursive: true });
        return { team: null, folds: false, reused: false };
      case 'case-renamed':
        renameSync(at(D), at(`${D}-tmp`));
        renameSync(at(`${D}-tmp`), at('.claude/skills/IZZY-DS'));
        // a case-insensitive volume (APFS) opens the kit folder's path as IZZY-DS; ext4 doesn't
        return { team: '.claude/skills/IZZY-DS', folds: existsSync(at(D)), reused: false };
      case 'linked':
        renameSync(at(D), at('.claude/skills/real'));
        symlinkSync('real', at(D));
        return { team: '.claude/skills/real', folds: false, reused: false };
      case 'remade':
        remakeByCopy(D);
        return { team: D, folds: false, reused: lstatSync(at(D)).ino === ino };
    }
  }
  // What `--rollback` gives after the action: the paths it restores, or the kept list it finishes with.
  function p2Rollback(plan: Plan, action: Action, n: number, fx: ReturnType<typeof move>): string {
    const copy = backupPath(plan.digest, `${D}/old.md`);
    // in the record's order: new.md, then old.md
    const both = (why: (name: string) => string) => [...(n === 2 ? [kept(`${D}/new.md`, why('new.md'))] : []), kept(`${D}/old.md`, why('old.md'), copy)];
    if (action === 'renamed' || action === 'removed' || (action === 'case-renamed' && !fx.folds)) {
      return finished(plan, [kept(`${D}/old.md`, `its folder ${D} is gone`, copy)], true);
    }
    if (action === 'case-renamed') return finished(plan, both((name) => `it now resolves to .claude/skills/IZZY-DS/${name}, not to the folder it was in when the apply began`), true);
    if (action === 'linked') {
      const target = realpathSync.native(at('.claude/skills/real'));
      // issue #224: a link is on the path now, so neither file is looked at, and each is kept, new.md after one step too
      const why = (name: string) => `it now resolves to .claude/skills/real/${name}, not to the folder it was in when the apply began (through the symlink ${D}, which leads to ${target})`;
      return finished(plan, [kept(`${D}/new.md`, why('new.md')) + toUndo(`${D}/new.md`), kept(`${D}/old.md`, why('old.md'), copy) + toUndo(`${D}/old.md`, copy)], true);
    }
    // remade: Linux may give the new folder the old inode (the documented limit, row 2): then it is taken for the old one
    if (fx.reused) return `finished ${JSON.stringify([...(n === 2 ? [`${D}/new.md`] : []), `${D}/old.md`])}`;
    return finished(plan, both(() => `its folder ${D} isn't the one that was there when the apply began`), true);
  }
  function checkTeam(action: Action, n: number, fx: ReturnType<typeof move>): void {
    if (fx.team === null) return;
    expect(read(`${fx.team}/team.md`)).toBe(TEAM);
    if (action === 'linked') {
      expect(existsSync(at('.claude/skills/real/old.md'))).toBe(false); // nothing restored through the link
      if (n === 2) expect(read('.claude/skills/real/new.md')).toBe(NEW); // nor removed through it
    }
  }

  for (const n of [1, 2]) {
    for (const action of ACTIONS) {
      it(`P2, stopped after ${n} step(s), kit folder ${action}: one --rollback finishes, old.md is listed, the team's content is intact`, async () => {
        const plan = await kitPlan([delOld, addNew], true);
        await stoppedAfter(plan, n);
        const fx = move(action);
        expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(p2Rollback(plan, action, n, fx));
        expect(await pending()).toBeNull();
        checkTeam(action, n, fx);
        expect(await rollbackPending(f.root, f.env)).toEqual([]);
      });

      it(`P2, stopped after ${n} step(s), kit folder ${action}, resumed: it applies, or refuses naming --rollback, which then finishes`, async () => {
        const plan = await kitPlan([delOld, addNew], true);
        await stoppedAfter(plan, n);
        const fx = move(action);
        const r = await outcome(applyPlan(f.root, applyOpts(f, plan, { consented: true })));
        const gone = action === 'renamed' || action === 'removed' || (action === 'case-renamed' && !fx.folds);
        // with n = 2, new.md is already where its path leads (through the case fold, the link or the copy): nothing to write
        // issue #224: a link where the plan saw a plain folder leads to another place than the plan was made for, whatever is
        // there: the resume is stale before any step, and --rollback finishes
        if (action === 'linked') {
          expect(r).toMatchObject({ name: 'PlanError', code: 'stale' });
          expect(message(r)).toBe(`${D}/old.md leads to .claude/skills/real/old.md now, through a linked folder the plan doesn't name; run ${cliAt(f.root)} apply --rollback, then plan again`);
          expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(p2Rollback(plan, action, n, fx));
          expect(await pending()).toBeNull();
          checkTeam(action, n, fx);
          return;
        }
        const refuses = gone || (n === 1 && !(action === 'remade' && fx.reused));
        if (!refuses) {
          expect(r).toMatchObject({ status: 'applied' });
          expect(await pending()).toBeNull();
          checkTeam(action, n, fx);
          return;
        }
        const rest = 'the rollback is not finished: it restored nothing but couldn\'t restore';
        const expected = gone
          ? `step 2 failed: its folder ${D} is gone; izzy-ds writes nothing into it; ${rest} ${D}/old.md: its folder ${D} is gone; run ${cliAt(f.root)} apply --rollback`
          : action === 'case-renamed'
            ? `step 2 failed: its folder ${D} isn't the one that was there when the apply began; izzy-ds writes nothing into it; ${rest} ${D}/old.md: ` +
              `it now resolves to .claude/skills/IZZY-DS/old.md, not to the folder it was in when the apply began; run ${cliAt(f.root)} apply --rollback`
            : `step 2 failed: its folder ${D} isn't the one that was there when the apply began; izzy-ds writes nothing into it; ${rest} ${D}/old.md: its folder ${D} ` +
                `isn't the one that was there when the apply began; run ${cliAt(f.root)} apply --rollback`;
        expect(message(r)).toBe(expected);
        // the way out it names
        expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(p2Rollback(plan, action, 1, fx));
        expect(await pending()).toBeNull();
        checkTeam(action, n, fx);
      });
    }
  }
});

describe.skipIf(process.platform === 'win32')('row 1 (M-2): a folder or a link at a journaled path is kept and listed, and nothing goes through it', () => {
  it('a folder at a created path', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
    await stoppedAfter(plan, 1);
    rmSync(at('docs/new/a.md'));
    mkdirSync(at('docs/new/a.md'));
    writeFileSync(at('docs/new/a.md/inner.md'), TEAM);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [kept('docs/new/a.md', 'it is now a folder')], false));
    expect(read('docs/new/a.md/inner.md')).toBe(TEAM);
    expect(await pending()).toBeNull();
    expect(existsSync(at(stagingDir(plan.digest)))).toBe(false); // nothing from before the apply to keep
  });

  it('a folder at a created path, resumed: refused, naming --rollback, which then finishes', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
    await stoppedAfter(plan, 1);
    rmSync(at('docs/new/a.md'));
    mkdirSync(at('docs/new/a.md'));
    writeFileSync(at('docs/new/a.md/inner.md'), TEAM);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(
      `docs/new/a.md changed while the apply was interrupted ("docs/new/a.md" is a directory, not a regular file); run ${cliAt(f.root)} apply --rollback, then plan again`,
    );
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [kept('docs/new/a.md', 'it is now a folder')], false));
    expect(read('docs/new/a.md/inner.md')).toBe(TEAM);
    expect(await pending()).toBeNull();
  });

  it('a link at an edited path, its target holding the apply\'s bytes: nothing is written through it', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1);
    writeFileSync(at('docs/target.md'), 'x2\n');
    rmSync(at('docs/x.md'));
    symlinkSync('target.md', at('docs/x.md'));
    const copy = backupPath(plan.digest, 'docs/x.md');
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [kept('docs/x.md', 'it is now a link', copy)], true));
    expect(read('docs/target.md')).toBe('x2\n');
    expect(lstatSync(at('docs/x.md')).isSymbolicLink()).toBe(true);
    expect(read(copy)).toBe('x\n');
    expect(await pending()).toBeNull();
  });

  it('a link at an edited path, resumed: it applies (the link leads to the result)', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1);
    writeFileSync(at('docs/target.md'), 'x2\n');
    rmSync(at('docs/x.md'));
    symlinkSync('target.md', at('docs/x.md'));
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    expect(read('docs/target.md')).toBe('x2\n');
  });

  it('a link at a created path, its target holding the apply\'s bytes: nothing is removed through it', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
    await stoppedAfter(plan, 1);
    writeFileSync(at('docs/target.md'), 'a\n');
    rmSync(at('docs/new/a.md'));
    symlinkSync('../target.md', at('docs/new/a.md'));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(finished(plan, [kept('docs/new/a.md', 'it is now a link')], false));
    expect(read('docs/target.md')).toBe('a\n');
    expect(lstatSync(at('docs/new/a.md')).isSymbolicLink()).toBe(true);
    expect(await pending()).toBeNull();
  });

  it('a link at a created path, resumed: it applies (the link leads to the result)', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
    await stoppedAfter(plan, 1);
    writeFileSync(at('docs/target.md'), 'a\n');
    rmSync(at('docs/new/a.md'));
    symlinkSync('../target.md', at('docs/new/a.md'));
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    expect(read('docs/target.md')).toBe('a\n');
  });

  it("round 9's swapped docs, resumed: it applies (docs/x.md already holds the result)", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1);
    rmSync(at('docs'), { recursive: true });
    mkdirSync(at('docs'));
    writeFileSync(at('docs/x.md'), 'x2\n');
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    expect(read('docs/x.md')).toBe('x2\n');
  });
});

describe.skipIf(process.platform === 'win32')('row 2 (the documented limit): a re-made begin-time folder may take its old inode', () => {
  it("I-2's apply form: team.md and x.md are unchanged, whichever way the inode went", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
    await beginTransaction(f.root, plan, f.env); // killed right after begin
    const was = lstatSync(at('docs')).ino;
    remakeByCopy('docs');
    writeFileSync(at('docs/team.md'), 'team\n');
    const reused = lstatSync(at('docs')).ino === was;
    const r = await outcome(applyPlan(f.root, applyOpts(f, plan)));
    expect(read('docs/team.md')).toBe('team\n');
    expect(read('docs/x.md')).toBe('x\n');
    if (reused) {
      // the limit: dev and ino name the folder, so the planned file lands in the re-made one; no team file is touched
      expect(r).toMatchObject({ status: 'applied' });
      expect(readdirSync(at('docs')).sort()).toEqual(['new', 'team.md', 'x.md']);
      return;
    }
    expect(message(r)).toBe("step 1 failed: its folder docs isn't the one that was there when the apply began; izzy-ds writes nothing into it; the plan was rolled back (nothing needed restoring)");
    expect(readdirSync(at('docs')).sort()).toEqual(['team.md', 'x.md']);
  });

  it('a team docs/new/a.md already in the re-made folder is kept with its bytes; the apply refuses and lists it', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
    await beginTransaction(f.root, plan, f.env);
    remakeByCopy('docs');
    mkdirSync(at('docs/new'));
    writeFileSync(at('docs/new/a.md'), TEAM);
    // either way the inode went: the resume reads the planned path first, and the team's file there is no state the apply
    // left it in, so it refuses before it looks at a folder
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(`docs/new/a.md changed while the apply was interrupted; run ${cliAt(f.root)} apply --rollback, then plan again`);
    expect(read('docs/new/a.md')).toBe(TEAM);
    // the way out it names
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      finished(plan, ['docs/new/a.md: changed since the apply stopped; izzy-ds kept your version (the apply had created it)', kept('docs/new', `${UNRECORDED}; it holds files izzy-ds never wrote`)], false),
    );
    expect(read('docs/new/a.md')).toBe(TEAM);
    expect(await pending()).toBeNull();
  });

  it('the rollback form: team.md is unchanged, whichever way the inode went', async () => {
    const plan = await kitPlan([delOld]);
    await stoppedAfter(plan, 1);
    const was = lstatSync(at(D)).ino;
    fs.rmdirSync(at(D));
    mkdirSync(at(D));
    writeFileSync(at(`${D}/team.md`), 'team\n');
    const reused = lstatSync(at(D)).ino === was;
    const r = await outcome(rollbackPending(f.root, f.env));
    expect(read(`${D}/team.md`)).toBe('team\n');
    expect(await pending()).toBeNull();
    if (reused) {
      // the limit: the deleted kit file is restored into the re-made folder, beside the team's file
      expect(r).toEqual([`${D}/old.md`]);
      expect(read(`${D}/old.md`)).toBe(OLD);
      return;
    }
    const copy = backupPath(plan.digest, `${D}/old.md`);
    expect(message(r)).toBe(finished(plan, [kept(`${D}/old.md`, `its folder ${D} isn't the one that was there when the apply began`, copy)], true));
    expect(existsSync(at(`${D}/old.md`))).toBe(false);
  });

  it("a team old.md in the re-made folder is kept with its bytes and listed, never overwritten", async () => {
    const plan = await kitPlan([delOld]);
    await stoppedAfter(plan, 1);
    fs.rmdirSync(at(D));
    mkdirSync(at(D));
    writeFileSync(at(`${D}/old.md`), "the team's own old.md\n");
    const copy = backupPath(plan.digest, `${D}/old.md`);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      `the rollback finished, but izzy-ds kept files that changed since the apply stopped: ${D}/old.md: changed since the apply stopped; izzy-ds kept your version. ` +
        `The version from before the apply is ${copy}. Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect(read(`${D}/old.md`)).toBe("the team's own old.md\n");
    expect(await pending()).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('row 3: the branch with no test', () => {
  it('a team folder made, under a spelling that folds to it, where a placed folder was removed is never that folder when its birth time is later', async () => {
    const plan = await planned(f, draft('init', [create('New/a.md', 'a\n'), create('new/b.md', 'b\n')]));
    await stoppedAfter(plan, 1);
    const placed = lstatSync(at('New'), { bigint: true });
    await sleep(20); // a team is never as quick as a coarse file-system clock tick
    rmSync(at('New'), { recursive: true });
    mkdirSync(at('new'));
    writeFileSync(at('new/team.md'), TEAM);
    const team = lstatSync(at('new'), { bigint: true });
    const r = await outcome(rollbackPending(f.root, f.env));
    expect(read('new/team.md')).toBe(TEAM);
    expect(await pending()).toBeNull();
    if (team.ino === placed.ino && team.birthtimeNs === 0n) {
      // the placed-folder limit (no birth time): the team's folder is taken for the apply's; it holds a file, so it stays
      expect(r).toEqual([]);
      return;
    }
    const unrecorded = kept('new', `${UNRECORDED}; it holds files izzy-ds never wrote`);
    // a case-insensitive volume opens New as the team's new: another folder than the one the apply placed
    const items = existsSync(at('New')) ? [unrecorded, kept('New', "it isn't the folder the apply created")] : [unrecorded];
    expect(message(r)).toBe(finished(plan, items, false));
  });

  it('the same, with the inode taken for certain: the record as Linux leaves it, so it runs on any file system', async () => {
    const plan = await planned(f, draft('init', [create('New/a.md', 'a\n'), create('new/b.md', 'b\n')]));
    await stoppedAfter(plan, 1);
    rmSync(at('New'), { recursive: true });
    mkdirSync(at('new'));
    writeFileSync(at('new/team.md'), TEAM);
    const team = lstatSync(at('new'), { bigint: true });
    // test input: the per-user record as a file system that reuses inodes leaves it: the placed New's identity is the team
    // folder's device and inode, with a birth time just before its own (none, where the file system keeps none)
    const file = pendingRecordPath(f.env);
    const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { segments: Record<string, object> }> };
    const birth = team.birthtimeNs === 0n ? '0' : String(team.birthtimeNs - 1n);
    for (const record of Object.values(all.transactions)) record.segments.New = { dev: String(team.dev), ino: String(team.ino), link: false, birth, placed: true };
    writeFileSync(file, JSON.stringify(all));
    const r = await outcome(rollbackPending(f.root, f.env));
    expect(read('new/team.md')).toBe(TEAM);
    expect(await pending()).toBeNull();
    if (team.birthtimeNs === 0n) {
      expect(r).toEqual([]); // the placed-folder limit (no birth time): taken for the apply's; it holds a file, so it stays
      return;
    }
    const unrecorded = kept('new', `${UNRECORDED}; it holds files izzy-ds never wrote`);
    // on a case-insensitive volume New is the team's new too, the same inode with a later birth time: another folder
    const items = existsSync(at('New')) ? [unrecorded, kept('New', "it isn't the folder the apply created")] : [unrecorded];
    expect(message(r)).toBe(finished(plan, items, false));
  });
});

// Every refusal a rollback after a stop can still give before it touches anything, each followed through its named way
// out until the rollback finishes. The base: docs/x.md edited from x to x2 by a run stopped after that step, with a
// manifest staged too.
describe.skipIf(process.platform === 'win32')('row 1: each refusal left after a stop names a way out that finishes the rollback', () => {
  const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited
  const ownerJson = (pid: number) => JSON.stringify({ pid, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n';
  const MANIFEST = { version: 1 as const, kit: '0.0.0', files: {}, blocks: {} };
  async function base(): Promise<Plan> {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await saveManifest(f.root, MANIFEST);
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1);
    return plan;
  }
  interface Way {
    message: string;
    fix: () => void | Promise<void>;
  }
  // follows each way out in turn, then expects the rollback to finish with `restored` and docs/x.md back to x
  async function follow(ways: Way[], restored: string[], run: () => Promise<unknown> = () => rollbackPending(f.root, f.env)): Promise<void> {
    for (const way of ways) {
      expect(message(await outcome(run()))).toBe(way.message);
      await way.fix();
      run = () => rollbackPending(f.root, f.env);
    }
    expect(await rollbackPending(f.root, f.env)).toEqual(restored);
    expect(read('docs/x.md')).toBe('x\n');
    expect(await pending()).toBeNull();
  }
  const aside = (rel: string) => path.join(f.home, `aside-${path.basename(rel)}`);
  const linkAway = (rel: string) => {
    renameSync(at(rel), aside(rel));
    symlinkSync(aside(rel), at(rel));
    return realpathSync.native(aside(rel));
  };
  const putBack = (rel: string) => () => {
    rmSync(at(rel));
    renameSync(aside(rel), at(rel));
  };
  // Round 15, row 3 changes these: a per-user record that no longer holds the transaction, or a folder at its recorded path
  // that isn't the recorded one, leaves it `lost` (ownerOf): both ways out. Round 16 changes the second: never steps by hand
  // (followed in a shell they overwrote team edits and went through links), but `izzy-ds apply --rollback --adopt`, followed
  // here as printed, which restores docs/x.md from staging's copy of the steps. Round 12's "check the files and set pending
  // to null by hand", on its own, lost the copies, and is gone.
  const NO_LONGER = ', which no longer holds it';
  const lostText = (plan: Plan, why: string) =>
    `${JOURNAL_PATH} records an apply in progress (${plan.digest}) that uid ${process.getuid!()} began, with its record in ` +
    `${path.join(realpathSync.native(path.dirname(userStateDir(f.env))), 'izzy-ds')}${why}; izzy-ds finishes a transaction only as the uid that began it, from that ` +
    'record, so nothing was changed: if izzy-ds ran in a container or on another machine, finish it there; if that run, container or machine is gone for good, ' +
    `run ${cliAt(f.root)} apply --rollback --adopt`;
  const lost = (plan: Plan, why: string): Way => ({ message: lostText(plan, why), fix: async () => expect(await adoptPending(f.root, f.env)).toEqual(['docs/x.md']) });

  it('.izzy-ds is a link: restore the folder', async () => {
    await base();
    const target = linkAway('.izzy-ds');
    await follow([{ message: `.izzy-ds is a link to ${target}; restore the folder, then run ${cliAt(f.root)} apply --rollback`, fix: putBack('.izzy-ds') }], ['docs/x.md']);
  });

  for (const rel of [JOURNAL_PATH, MANIFEST_PATH, PLAN_PATH, PLAN_DIFF_PATH]) {
    it(`${rel} is a link: restore it`, async () => {
      await base();
      const target = linkAway(rel);
      await follow([{ message: `${rel} is a link to ${target}; restore it, then run ${cliAt(f.root)} apply --rollback${rel === MANIFEST_PATH ? WITHOUT_MANIFEST : ''}`, fix: putBack(rel) }], ['docs/x.md']);
    });
  }

  it(`${MANIFEST_PATH} is a folder: restore it`, async () => {
    await base();
    renameSync(at(MANIFEST_PATH), aside(MANIFEST_PATH));
    mkdirSync(at(MANIFEST_PATH));
    const fix = () => {
      fs.rmdirSync(at(MANIFEST_PATH));
      renameSync(aside(MANIFEST_PATH), at(MANIFEST_PATH));
    };
    await follow([{ message: `${MANIFEST_PATH} is not a regular file; restore it, then run ${cliAt(f.root)} apply --rollback${WITHOUT_MANIFEST}`, fix }], ['docs/x.md']);
  });

  for (const [what, text] of [
    ['not JSON', '{ not json'],
    ['not a journal', '{ "version": 2 }\n'],
  ] as const) {
    it(`${JOURNAL_PATH} is ${what}: restore it`, async () => {
      await base();
      const was = read(JOURNAL_PATH);
      writeFileSync(at(JOURNAL_PATH), text);
      let why = '';
      try {
        JSON.parse(text);
        why = `${JOURNAL_PATH}: version: Invalid input: expected 1`;
      } catch (e) {
        why = `${JOURNAL_PATH} is not valid JSON: ${(e as Error).message}`;
      }
      await follow([{ message: `${why}; restore it, then run ${cliAt(f.root)} apply --rollback`, fix: () => writeFileSync(at(JOURNAL_PATH), was) }], ['docs/x.md']);
    });
  }

  it('the per-user record no longer holds the transaction: both ways out; --adopt, as printed, finishes it', async () => {
    const plan = await base();
    rmSync(pendingRecordPath(f.env));
    await follow([lost(plan, NO_LONGER)], []);
  });

  // Round 17, row 8 changes this one: no way out is ever "by hand". The journal's backups aren't the recorded ones, so izzy-ds
  // can't tell the copies from team edits: --rollback lists each copy with its path, keeps the folder and ends the pending
  // transaction (row 1's case), restoring nothing; the copy stays, and nothing is pending after it.
  it("the journal's backups aren't the recorded ones: --rollback lists each copy, keeps the folder and ends the pending transaction", async () => {
    const plan = await base();
    const journal = JSON.parse(read(JOURNAL_PATH)) as { pending: { backups: Record<string, string | null> } };
    journal.pending.backups['docs/x.md'] = null;
    writeFileSync(at(JOURNAL_PATH), JSON.stringify(journal));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      `${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) whose backups in the journal aren't the ones izzy-ds recorded when it began, so izzy-ds ` +
        `can't tell these files from team edits, and restored nothing: ${backupPath(plan.digest, 'docs/x.md')} is docs/x.md's version from before the apply; izzy-ds ` +
        'keeps this folder, never deletes it, and no longer counts it as pending',
    );
    expect([read('docs/x.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'x\n']);
    expect(await pending()).toBeNull();
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
  });

  // Round 12, row 2 changes these: after a stop, --rollback never refuses over a copy, so the "restore by hand" ways out are
  // gone. A file the apply changed whose copy is gone or changed is kept as the apply left it, listed with the reason, and the
  // rollback finishes in one run (the staging folder's own refusals stay: its way out then leads here).
  const keeps = async (why: string) => {
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(`the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/x.md: ${why}; izzy-ds left it as it is.`);
    expect(read('docs/x.md')).toBe('x2\n');
    expect(await pending()).toBeNull();
  };
  const GONE = 'its copy from before the apply is gone';
  const CHANGED = 'its copy from before the apply changed';

  it('the staging folder is a link: remove it, then --rollback keeps docs/x.md (its copy is gone) and finishes', async () => {
    await base();
    linkAway('.izzy-ds/staging');
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      '.izzy-ds/staging is a symlink; izzy-ds keeps its staging copies only in a real folder: remove the link, then re-run',
    );
    rmSync(at('.izzy-ds/staging'));
    await keeps(GONE);
  });

  it('the staging folder is a file: remove it, then --rollback keeps docs/x.md (its copy is gone) and finishes', async () => {
    await base();
    renameSync(at('.izzy-ds/staging'), aside('.izzy-ds/staging'));
    writeFileSync(at('.izzy-ds/staging'), TEAM);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      '.izzy-ds/staging is not a folder; izzy-ds keeps its staging copies only in a real folder: remove it, then re-run',
    );
    rmSync(at('.izzy-ds/staging'));
    await keeps(GONE);
  });

  it('a staged copy is a link: never read through; --rollback keeps docs/x.md and finishes', async () => {
    const plan = await base();
    linkAway(backupPath(plan.digest, 'docs/x.md'));
    await keeps(CHANGED);
  });

  for (const [what, change, why] of [
    ['edited', (copy: string) => writeFileSync(at(copy), 'planted\n'), CHANGED],
    ['gone', (copy: string) => rmSync(at(copy)), GONE],
  ] as const) {
    it(`a staged copy is ${what}: --rollback keeps docs/x.md and finishes`, async () => {
      const plan = await base();
      change(backupPath(plan.digest, 'docs/x.md'));
      await keeps(why);
    });
  }

  it("the manifest's staged copy is a link: never read through; the manifest needs nothing, and --rollback finishes", async () => {
    const plan = await base();
    linkAway(backupPath(plan.digest, MANIFEST_PATH));
    await follow([], ['docs/x.md']);
  });

  it("the manifest's staged copy is edited after the manifest was saved with the team's version: the manifest is kept as theirs", async () => {
    const plan = await base();
    await saveManifest(f.root, { ...MANIFEST, kit: '0.0.1' }); // test input: a manifest no step of the apply left
    const changed = read(MANIFEST_PATH);
    writeFileSync(at(backupPath(plan.digest, MANIFEST_PATH)), 'planted\n');
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      `the rollback finished, but izzy-ds kept files that changed since the apply stopped: ${MANIFEST_PATH}: changed since the apply stopped; izzy-ds kept ` +
        `your version. ${CHANGED[0]!.toUpperCase()}${CHANGED.slice(1)}.`,
    );
    expect(read(MANIFEST_PATH)).toBe(changed);
    expect(read('docs/x.md')).toBe('x\n');
  });

  for (const [what, change, why] of [
    ['not a record izzy-ds wrote', (file: string) => writeFileSync(file, '{}\n', { mode: 0o600 }), 'not a record izzy-ds wrote'],
    ['a link', (file: string) => (renameSync(file, `${file}-aside`), symlinkSync(`${file}-aside`, file)), 'a symbolic link'],
    ['writable by others', (file: string) => chmodSync(file, 0o666), 'writable by group or others'],
  ] as const) {
    it(`the per-user pending record is ${what}: delete it, then --adopt finishes it`, async () => {
      const plan = await base();
      const file = pendingRecordPath(f.env);
      change(file);
      await follow([{ message: `${file} is ${why}; delete it and re-run`, fix: () => rmSync(file) }, lost(plan, NO_LONGER)], []);
    });
  }

  // A run under sudo leaves the per-user folder, or a record in it, owned by root. The `uid` parameter stands in for the
  // user running izzy-ds; the same call with the owning uid stands in for the chown the message names.
  // Round 13, row 1(c) changes the first: with the `uid` parameter standing in for another user, the XDG_CONFIG_HOME
  // holding the folder is another uid's too (no test here can chown), and no run writes a per-user folder in a HOME
  // another uid owns, so that is what is named first. The chown of a run's own per-user folder inside its own HOME
  // (row 1(d)) is checked with real ownership in apply-sudo.test.ts. Round 14, row 1 names the resolved folder (on
  // macOS the temp folder is under /var, a link to /private/var).
  it.skipIf(process.getuid === undefined)("the per-user folder and the XDG_CONFIG_HOME holding it are another user's: set one you own, then --rollback finishes", async () => {
    await base();
    const owner = lstatSync(userStateDir(f.env)).uid;
    const me = owner + 1; // test input: the user running izzy-ds, who owns neither
    expect(message(await outcome(ensureUserStateDir(f.env, process.platform, me)))).toBe(
      `${realpathSync.native(f.env.XDG_CONFIG_HOME ?? '')} belongs to uid ${owner}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me} owns`,
    );
    expect(await ensureUserStateDir(f.env, process.platform, owner)).toBe(userStateDir(f.env)); // the owner's own run
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(read('docs/x.md')).toBe('x\n');
    expect(await pending()).toBeNull();
  });

  it.skipIf(process.getuid === undefined)('a per-user record owned by another user, at a path with a space and a quote: the command quotes it', async () => {
    const env = { XDG_CONFIG_HOME: path.join(f.home, "my config's") };
    const dir = await ensureUserStateDir(env);
    writeFileSync(path.join(dir, 'pending.json'), '{}\n', { mode: 0o600 });
    const owner = lstatSync(dir).uid;
    expect(message(await outcome(checkUserStateFile(path.join(dir, 'pending.json'), process.platform, owner + 1)))).toBe(
      `${path.join(dir, 'pending.json')} is owned by another user (uid ${owner}), as a run under sudo leaves it; ` +
        `make it yours (sudo chown ${owner + 1} '${path.join(f.home, "my config'\\''s", 'izzy-ds', 'pending.json')}'), then run the command again`,
    );
  });

  it.skipIf(process.getuid === undefined)('the per-user pending record is owned by another user: make it yours, then --rollback finishes', async () => {
    await base();
    const file = pendingRecordPath(f.env);
    const owner = lstatSync(file).uid;
    const me = owner + 1; // test input: the user running izzy-ds, who isn't the record's owner
    expect(message(await outcome(checkUserStateFile(file, process.platform, me)))).toBe(
      `${file} is owned by another user (uid ${owner}), as a run under sudo leaves it; make it yours (sudo chown ${me} ${file}), then run the command again`,
    );
    expect(await checkUserStateFile(file, process.platform, owner)).toBe('ok'); // after the chown, the record is the user's
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(read('docs/x.md')).toBe('x\n');
    expect(await pending()).toBeNull();
  });

  it('the per-user folder is a link: replace it with the folder it led to', async () => {
    await base();
    const dir = userStateDir(f.env);
    renameSync(dir, `${dir}-real`);
    symlinkSync(`${dir}-real`, dir);
    const fix = () => {
      rmSync(dir);
      renameSync(`${dir}-real`, dir);
    };
    await follow([{ message: `${dir} is a symbolic link; replace it with a folder of your own, then re-run the command`, fix }], ['docs/x.md']);
  });

  // Round 15, row 3: a file where the recorded folder was isn't that folder, so the record is lost: both ways out first.
  // Round 16: --adopt, followed as printed, finds the file in the way of this run's per-user folder, which it writes to take
  // the transaction over: that way out comes next, then --adopt finishes it.
  it('the per-user folder is a file: both ways out; --adopt names the file, then, once it is moved away, finishes', async () => {
    const plan = await base();
    const dir = userStateDir(f.env);
    rmSync(dir, { recursive: true });
    writeFileSync(dir, TEAM);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(lostText(plan, ", which isn't the folder that held it when the apply began"));
    expect(message(await outcome(adoptPending(f.root, f.env)))).toBe(`${dir} is not a folder; move it away, then re-run the command`);
    renameSync(dir, `${dir}-aside`);
    expect(await adoptPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(read('docs/x.md')).toBe('x\n');
    expect(await pending()).toBeNull();
  });

  it("the repo's apply lock is a link: delete it", async () => {
    await base();
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    symlinkSync(f.home, lock);
    await follow([{ message: `${lock} is a symbolic link; delete it and re-run`, fix: () => rmSync(lock) }], ['docs/x.md']);
  });

  it("the repo's apply lock has no owner record: delete it", async () => {
    await base();
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    mkdirSync(lock);
    await follow([{ message: `${lock} has no owner record; if no izzy-ds apply is running, delete it and re-run`, fix: () => fs.rmdirSync(lock) }], ['docs/x.md']);
  });

  it("a stopped run's takeover lock: delete it", async () => {
    await base();
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    mkdirSync(lock);
    writeFileSync(path.join(lock, 'owner.json'), ownerJson(deadPid()));
    mkdirSync(`${lock}.takeover`);
    writeFileSync(path.join(`${lock}.takeover`, 'owner.json'), ownerJson(deadPid()));
    const message = `${lock}.takeover was left by a stopped run; if no izzy-ds apply is running, delete it and re-run`;
    await follow([{ message, fix: () => rmSync(`${lock}.takeover`, { recursive: true }) }], ['docs/x.md']);
  });

  it("the repo's apply lock is held by a live process: delete it once no apply runs", async () => {
    await base();
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    mkdirSync(lock);
    writeFileSync(path.join(lock, 'owner.json'), ownerJson(process.ppid)); // a live process that isn't izzy-ds
    const message = `another izzy-ds apply is running in this repo (pid ${process.ppid}, started 2026-10-30T09:00:00.000Z); wait for it to finish, or, if no izzy-ds apply is running, delete ${lock} and re-run`;
    await follow([{ message, fix: () => rmSync(lock, { recursive: true }) }], ['docs/x.md']);
  });

  it('before the restores: the per-user record lock is a link; delete it, and the next --rollback finishes', async () => {
    await base();
    const lock = `${pendingRecordPath(f.env)}.lock`;
    symlinkSync(f.home, lock);
    // issue #234: the record is marked rolling back before anything is restored, so the lock is met first, and nothing is half done
    await follow([{ message: `${lock} is a symbolic link; delete it and re-run`, fix: () => rmSync(lock) }], ['docs/x.md']);
    expect(existsSync(pendingRecordPath(f.env))).toBe(false);
  });

  for (const [what, plant, why] of [
    ['has no owner record', (lock: string) => mkdirSync(lock), (lock: string) => `${lock} has no owner record; if no izzy-ds run is running, delete it and re-run`],
    [
      "is a stopped run's takeover lock",
      (lock: string) => {
        mkdirSync(lock);
        writeFileSync(path.join(lock, 'owner.json'), ownerJson(deadPid()));
        mkdirSync(`${lock}.takeover`);
        writeFileSync(path.join(`${lock}.takeover`, 'owner.json'), ownerJson(deadPid()));
      },
      (lock: string) => `${lock}.takeover was left by a stopped run; if no izzy-ds run is running, delete it and re-run`,
    ],
    [
      'is held by a live process',
      (lock: string) => {
        mkdirSync(lock);
        writeFileSync(path.join(lock, 'owner.json'), ownerJson(process.ppid)); // a live process that isn't izzy-ds
      },
      (lock: string) =>
        `another izzy-ds run is writing pending.json (pid ${process.ppid}, started 2026-10-30T09:00:00.000Z); wait for it to finish, or, if no izzy-ds run is going, delete ${lock} and re-run`,
    ],
  ] as const) {
    it(`before the restores: the per-user record lock ${what}; delete it, and the next --rollback finishes`, async () => {
      await base();
      const lock = `${pendingRecordPath(f.env)}.lock`;
      plant(lock);
      const fix = () => {
        rmSync(lock, { recursive: true });
        rmSync(`${lock}.takeover`, { recursive: true, force: true });
      };
      await follow([{ message: why(lock), fix }], ['docs/x.md']);
      expect(existsSync(pendingRecordPath(f.env))).toBe(false);
    }, limit(20_000)); // a live holder of a record lock is waited for 10 s
  }

  // a resume refused before it touches anything: each way out it names, followed, finishes the rollback
  it('resumed, .izzy-ds is a link: restore the folder, then --rollback', async () => {
    const plan = await base();
    const target = linkAway('.izzy-ds');
    const run = () => applyPlan(f.root, applyOpts(f, plan));
    await follow([{ message: `.izzy-ds is a link to ${target}; restore the folder, then run ${cliAt(f.root)} apply --rollback`, fix: putBack('.izzy-ds') }], ['docs/x.md'], run);
  });

  // Round 12, row 2: the rollback a resume names now finishes in one run, keeping docs/x.md
  it('resumed, the staging folder is a link: remove it, then --rollback keeps docs/x.md and finishes', async () => {
    const plan = await base();
    linkAway('.izzy-ds/staging');
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(
      '.izzy-ds/staging is a symlink; izzy-ds keeps its staging copies only in a real folder: remove the link, then re-run',
    );
    rmSync(at('.izzy-ds/staging'));
    await keeps(GONE);
  });

  // Round 11, row 1 changed the first message (a resume needs every staged copy and names only --rollback); round 12, row 2
  // the second: that rollback keeps docs/x.md and finishes in one run.
  it('resumed, a staged copy is edited: the resume names --rollback, which keeps docs/x.md and finishes', async () => {
    const plan = await base();
    writeFileSync(at(backupPath(plan.digest, 'docs/x.md')), 'planted\n');
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(
      `${backupPath(plan.digest, 'docs/x.md')} doesn't hold the copy izzy-ds made of docs/x.md before applying; izzy-ds resumes an apply only while it can still ` +
        `undo it, so it changed nothing; run ${cliAt(f.root)} apply --rollback`,
    );
    await keeps(CHANGED);
  });

  it('apply, finishing an interrupted rollback: it finishes in one run too, keeping what it cannot safely undo', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, { kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }));
    const runner = fakeRunner(() => {
      renameSync(at('docs'), at('docs-team'));
      symlinkSync('docs-team', at('docs'));
      return 1;
    }).runner;
    const why = `it now resolves to docs-team/x.md, not to the folder it was in when the apply began (through the symlink docs, which leads to ${realpathSync.native(f.root)}/docs-team)`;
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan, { runner }))))).toBe(
      `step 2 failed: npm install exited with code 1; the rollback is not finished: it restored nothing but couldn't restore docs/x.md: ${why}; run ${cliAt(f.root)} apply --rollback`,
    );
    const copy = backupPath(plan.digest, 'docs/x.md');
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(
      'the last apply of this plan failed and its rollback was interrupted; izzy-ds finished the rollback (nothing needed restoring). Nothing was applied: fix what ' +
        `made it fail, then apply again. izzy-ds kept what it couldn't safely undo: ${kept('docs/x.md', why, copy)}${toUndo('docs/x.md', copy)}. Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect(read('docs-team/x.md')).toBe('x2\n');
    expect(read(copy)).toBe('x\n');
    expect(await pending()).toBeNull();
  });

  it('apply, finishing an interrupted rollback, with plan.json gone: --rollback finishes it', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await saveManifest(f.root, MANIFEST);
    const plan = await planned(f, draft('init', [editX, { kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }));
    // the run step fails and the in-process rollback leaves docs/x.md: its folder is a link by then
    const runner = fakeRunner(() => {
      renameSync(at('docs'), at('docs-team'));
      symlinkSync('docs-team', at('docs'));
      return 1;
    }).runner;
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan, { runner }))))).toBe(
      `step 2 failed: npm install exited with code 1; the rollback is not finished: it restored nothing but couldn't restore docs/x.md: it now resolves to docs-team/x.md, ` +
        `not to the folder it was in when the apply began (through the symlink docs, which leads to ${realpathSync.native(at('docs-team'))}); run ${cliAt(f.root)} apply --rollback`,
    );
    rmSync(at(PLAN_PATH));
    const copy = backupPath(plan.digest, 'docs/x.md');
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(`plan.json is gone while an apply is pending; run ${cliAt(f.root)} apply --rollback`);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      finished(
        plan,
        [kept('docs/x.md', `it now resolves to docs-team/x.md, not to the folder it was in when the apply began (through the symlink docs, which leads to ${realpathSync.native(at('docs-team'))})`, copy) + toUndo('docs/x.md', copy)],
        true,
      ),
    );
    expect(read('docs-team/x.md')).toBe('x2\n');
    expect(await pending()).toBeNull();
  });
});
