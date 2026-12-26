import fs, { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { saveManifest } from '../../src/lifecycle/plan/manifest.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { stepLog } from '../helpers/steps.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';

// Task 3, round 7 (task-3-round7.md), the round-6 re-reviewer's repros (r6-review/repros/r6-review.test.ts in the ledger).
// Every repo, folder, link, plan and file below is a test input.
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
const TEMP = /^\.izzy-tmp-[0-9a-f]{16}$/;
const create = (p: string, contents: string): ApplyStep => ({ kind: 'create', path: p, contents, owner: 'project' });
const failingRun: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const at = (rel: string) => path.join(f.root, rel);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const placedNewdir = (op: string, args: readonly string[]) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}newdir`);
const openInNewdir = (op: string, args: readonly string[]) => op === 'open' && (args[0] ?? '').includes(`${path.sep}newdir${path.sep}.izzy-tmp-`);
async function killedAt(plan: Plan, match: (op: string, args: readonly string[]) => boolean): Promise<void> {
  const { stopped } = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), match);
  expect(stopped).toBe(true);
}
const finished = () => rollbackPending(f.root, f.env).then((r) => r, (e: Error) => e);

describe.skipIf(process.platform === 'win32')("row 1: a team folder made where the apply's was, even with its inode, is never the apply's", () => {
  it("H: killed after the record, before the rename; the team clears the temp folder and makes newdir/a.md; --rollback keeps the team's file", async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await killedAt(plan, placedNewdir);
    const temp = readdirSync(f.root).find((n) => TEMP.test(n))!;
    fs.rmdirSync(at(temp)); // the team cleans the stray empty folder (git clean -fd does the same); Linux reuses its inode next
    mkdirSync(at('newdir'));
    writeFileSync(at('newdir/a.md'), TEAM);
    const err = await finished();
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      // the team's a.md is decided first, as the team's (round 9, row 2); it and its folder are kept and listed, and the
      // rollback finishes (round 10, row 1)
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir/a.md: changed since the apply stopped; izzy-ds kept your version " +
        '(the apply had created it). newdir: izzy-ds never placed it there; izzy-ds left it as it is.',
    );
    expect(readFileSync(at('newdir/a.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(await finished()).toEqual([]);
  });

  it("H3: killed after newdir is placed, before a.md is written; the team remakes newdir with its own a.md; --rollback keeps it", async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await killedAt(plan, openInNewdir);
    const placed = fs.lstatSync(at('newdir')).ino;
    await new Promise((r) => setTimeout(r, 20)); // a team is never as quick as a coarse file-system clock tick
    fs.rmdirSync(at('newdir'));
    mkdirSync(at('newdir'));
    writeFileSync(at('newdir/a.md'), TEAM);
    const team = fs.lstatSync(at('newdir'), { bigint: true });
    const err = await finished();
    expect(err).toBeInstanceOf(ApplyError);
    // The team's a.md is decided first, as the team's: a conflict (round 9, rows 2 and 5). Where the team's folder is told
    // apart (another inode, or Linux's reused one with a later birth time, round 9, row 1), the folder is kept and listed
    // too (round 10, row 1); with the inode reused and no birth time, it can't be (the documented limit). Either way the
    // rollback finishes.
    expect((err as Error).message).toBe(
      Number(team.ino) === placed && team.birthtimeNs === 0n
        ? 'the rollback finished, but izzy-ds kept files that changed since the apply stopped: newdir/a.md: changed since the apply stopped; ' +
            'izzy-ds kept your version (the apply had created it).'
        : "the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir/a.md: changed since the apply stopped; izzy-ds kept your version " +
            "(the apply had created it). newdir: it isn't the folder the apply created; izzy-ds left it as it is.",
    );
    expect(readFileSync(at('newdir/a.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(await finished()).toEqual([]);
  });

  it('the content guard: a file at a created path that the apply never wrote is never deleted, on any file system', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await killedAt(plan, openInNewdir);
    writeFileSync(at('newdir/a.md'), TEAM); // the team writes its own a.md into the folder the apply made
    const err = await finished();
    expect(err).toBeInstanceOf(ApplyError);
    // after a stop it is a conflict, kept and listed, and the rollback finishes the rest (round 9, row 5)
    expect((err as Error).message).toBe(
      'the rollback finished, but izzy-ds kept files that changed since the apply stopped: newdir/a.md: changed since the apply stopped; ' +
        'izzy-ds kept your version (the apply had created it).',
    );
    expect(readFileSync(at('newdir/a.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('C: killed after the record, before the rename; a resume refuses the folder the team made there, which izzy-ds never placed', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await killedAt(plan, placedNewdir);
    await writeRepoFile(f.root, 'newdir/team.md', TEAM);
    const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      "step 1 failed: its folder newdir isn't one izzy-ds placed there; izzy-ds writes nothing into it; the rollback is not finished: it restored nothing but " +
        `couldn't restore newdir: izzy-ds never placed it there; izzy-ds left it as it is; run ${cliAt(f.root)} apply --rollback`,
    );
    expect(readdirSync(at('newdir'))).toEqual(['team.md']);
    // the way out it names (round 10, row 1): the folder is kept and listed, and the rollback finishes
    expect(((await finished()) as Error).message).toBe("the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir: izzy-ds never placed it there; izzy-ds left it as it is.");
    expect(readdirSync(at('newdir'))).toEqual(['team.md']);
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(readdirSync(f.root).filter((n) => TEMP.test(n))).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('row 2: two paths are aliases only when they fold to the same path', () => {
  it('E: a begin-time folder the team moves to a planned new path is never written into or removed', async () => {
    mkdirSync(at('docs')); // the team's folder, empty
    const plan = await planned(f, draft('init', [create('x/b.md', 'b\n'), failingRun, create('docs/n/a.md', 'a\n')], { packageManager: 'npm' }));
    await beginTransaction(f.root, plan, f.env); // killed before its first step: docs is recorded as a begin-time segment
    await rename(at('docs'), at('x'));
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message.startsWith("step 1 failed: x wasn't there when the apply began, and izzy-ds has no record of making it, so izzy-ds writes nothing into it;")).toBe(true);
    expect(readdirSync(at('x'))).toEqual([]);
    await rename(at('x'), at('docs'));
    expect(await finished()).toEqual([]);
    expect(readdirSync(at('docs'))).toEqual([]);
  });

  it('E3: a begin-time folder holding a team file, moved to a planned new path, gets nothing written into it', async () => {
    await writeRepoFile(f.root, 'docs/team.md', TEAM);
    const plan = await planned(f, draft('init', [create('x/b.md', 'b\n'), create('docs/n/a.md', 'a\n')]));
    await beginTransaction(f.root, plan, f.env);
    await rename(at('docs'), at('x'));
    const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message.startsWith("step 1 failed: x wasn't there when the apply began, and izzy-ds has no record of making it; it holds files izzy-ds never wrote")).toBe(true);
    expect(readdirSync(at('x'))).toEqual(['team.md']);
    expect(existsSync(at('docs'))).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('row 3: the documented limit of placing: only an empty folder can be replaced', () => {
  it("B: an empty team folder made at newdir in the instant before the rename is replaced, and the rollback removes the apply's", async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n'), failingRun], { packageManager: 'npm' }));
    const fsp = fs.promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    fsp.rename = async (src: string, dest: string) => {
      if (TEMP.test(path.basename(src)) && lstatSync(src).isDirectory() && path.basename(dest) === 'newdir') mkdirSync(dest);
      return real(src, dest);
    };
    syncBuiltinESMExports();
    let err: unknown;
    try {
      err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect((err as Error).message).toBe('step 2 failed: npm install exited with code 1; the plan was rolled back (restored newdir/a.md)');
    expect(existsSync(at('newdir'))).toBe(false); // the empty folder was replaced by the apply's, which the rollback removed
  });
});

describe('row 4: the debris sweep removes only the exact temp names it derives', () => {
  it("D: a team's .izzy-tmp-<hex> file and folders survive a failing apply's rollback and a resumed apply", async () => {
    const step = stepLog();
    step('write the files and plan');
    const name = '.izzy-tmp-0123456789abcdef';
    await writeRepoFile(f.root, 'src/index.ts', 'x\n');
    await writeRepoFile(f.root, `src/${name}`, TEAM);
    mkdirSync(at(name));
    mkdirSync(at('src/.izzy-tmp-fedcba9876543210'));
    const plan = await planned(f, draft('init', [create('src/new/a.md', 'a\n'), failingRun], { packageManager: 'npm' }));
    step('the failing apply and its rollback');
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    expect((err as Error).message).toBe('step 2 failed: npm install exited with code 1; the plan was rolled back (restored src/new/a.md)');
    const survived = () => [existsSync(at(`src/${name}`)), existsSync(at(name)), existsSync(at('src/.izzy-tmp-fedcba9876543210'))];
    expect(survived()).toEqual([true, true, true]);
    // a resumed apply sweeps too
    step('the resumed apply');
    await beginTransaction(f.root, plan, f.env);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(survived()).toEqual([true, true, true]);
  });
});

describe('row 5: the in-process rollback reads the record as it is now', () => {
  it('I: a failure after checkFolders recorded a folder rolls it back, and finishes', async () => {
    const plan = await planned(f, draft('init', [create('a/b/c.md', 'c\n')]));
    // the second level's temp mkdir fails (a full disk, a quota, EIO): `a` is already made, recorded and placed
    const fsp = fs.promises as unknown as { mkdir: (...a: unknown[]) => Promise<unknown> };
    const real = fsp.mkdir;
    fsp.mkdir = async (...args: unknown[]) => {
      const p = String(args[0]);
      if (path.basename(path.dirname(p)) === 'a' && TEMP.test(path.basename(p))) throw Object.assign(new Error('ENOSPC: no space left on device (test input)'), { code: 'ENOSPC' });
      return real(...args);
    };
    syncBuiltinESMExports();
    let err: unknown;
    try {
      err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    } finally {
      fsp.mkdir = real;
      syncBuiltinESMExports();
    }
    expect((err as Error).message).toBe('step 1 failed: ENOSPC: no space left on device (test input); the plan was rolled back (nothing needed restoring)');
    expect(existsSync(at('a'))).toBe(false);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('row 6: the guards row 1 added without a test', () => {
  for (const as of ['folder', 'link'] as const) {
    it(`G: a resume, the path's own begin-time folder swapped for the team's ${as}: nothing is written into it`, async () => {
      await writeRepoFile(f.root, 'docs/x.md', 'x\n');
      await writeRepoFile(f.root, 'teamdocs/team.md', TEAM);
      const plan = await planned(f, draft('init', [create('docs/a.md', 'a\n')]));
      await beginTransaction(f.root, plan, f.env);
      await rename(at('docs'), at('docs-aside'));
      if (as === 'folder') await rename(at('teamdocs'), at('docs'));
      else symlinkSync('teamdocs', at('docs'));
      const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
      if (as === 'folder') {
        expect(err).toBeInstanceOf(ApplyError);
        expect((err as Error).message.startsWith("step 1 failed: its folder docs isn't the one that was there when the apply began; izzy-ds writes nothing into it;")).toBe(true);
      } else {
        // issue #224: the plan was made with no link on the path, so the resume is stale before any step
        expect(err).toMatchObject({ name: 'PlanError', code: 'stale' });
        expect((err as Error).message).toContain('docs/a.md leads to teamdocs/a.md now, through a linked folder');
      }
      expect(readdirSync(at(as === 'folder' ? 'docs' : 'teamdocs'))).toEqual(['team.md']);
    });
  }

  it("J: a resume's delete step, its folder swapped for the team's: the team's identical file is never deleted", async () => {
    const OLD = 'old playbook\n';
    await writeRepoFile(f.root, '.claude/skills/izzy-ds/old.md', OLD);
    await writeRepoFile(f.root, 'teamskill/old.md', OLD); // the team's own copy, same bytes
    await writeRepoFile(f.root, 'teamskill/team.md', TEAM);
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { '.claude/skills/izzy-ds/old.md': { digest: sha256(OLD), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
    const plan = await planned(f, draft('update', [{ kind: 'delete', path: '.claude/skills/izzy-ds/old.md', digest: sha256(OLD), description: 'retired' }]));
    await beginTransaction(f.root, plan, f.env);
    await rename(at('.claude/skills/izzy-ds'), at('kit-aside'));
    await rename(at('teamskill'), at('.claude/skills/izzy-ds'));
    const err = await applyPlan(f.root, applyOpts(f, plan, { consented: true })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message.startsWith("step 1 failed: its folder .claude/skills/izzy-ds isn't the one that was there when the apply began; izzy-ds deletes nothing in it;")).toBe(true);
    expect(readdirSync(at('.claude/skills/izzy-ds')).sort()).toEqual(['old.md', 'team.md']);
  });
});

describe.skipIf(process.platform === 'win32')('row 7: a begin-time folder that is gone at a resume is never made again', () => {
  it('E2: the step refuses, nothing is made, and --rollback finishes', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), failingRun], { packageManager: 'npm' }));
    await beginTransaction(f.root, plan, f.env);
    await rename(at('docs'), at('docs-moved')); // the team moves it away meanwhile
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      'step 1 failed: its folder docs is gone; izzy-ds writes nothing into it; the plan was rolled back (nothing needed restoring)',
    );
    expect(existsSync(at('docs'))).toBe(false);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});

