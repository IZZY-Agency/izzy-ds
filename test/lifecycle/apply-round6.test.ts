import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';
import { cliAt } from './helpers/printed.js';

// Task 3, round 6 (task-3-round6.md), the round-5 re-reviewer's repros. Every repo, folder, link, plan and file below is a
// test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const TEAM = "the team's file\n";
const failingRun: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const create = (p: string, contents: string): ApplyStep => ({ kind: 'create', path: p, contents, owner: 'project' });
const at = (rel: string) => path.join(f.root, rel);
// `rel` moved aside to `aside`, and `team` put in its place (moved there, or as a link to it)
async function swap(rel: string, aside: string, team: string, as: 'folder' | 'link'): Promise<void> {
  await rename(at(rel), at(aside));
  if (as === 'folder') await rename(at(team), at(rel));
  else await symlink(team, at(rel));
}
// the team's folder back where it was, and the apply's own folder back in place
async function putBack(rel: string, aside: string, team: string, as: 'folder' | 'link'): Promise<void> {
  if (as === 'folder') await rename(at(rel), at(team));
  else await rm(at(rel));
  await rename(at(aside), at(rel));
}
const REFUSED_CREATED = (rel: string) => `its folder ${rel} isn't the one the apply created; izzy-ds writes nothing into it`;
const REFUSED_BEGUN = (rel: string) => `its folder ${rel} isn't the one that was there when the apply began; izzy-ds writes nothing into it`;

// issue #224: the plan was made with no link on the path, so a link there now makes the resume stale before any step
function expectStale(err: unknown, p: string, now: string): void {
  expect(err).toMatchObject({ name: 'PlanError', code: 'stale' });
  expect((err as Error).message).toContain(`${p} leads to ${now} now, through a linked folder`);
}

describe.skipIf(process.platform === 'win32')('row 1: a step never writes into a recorded folder that is no longer the one recorded', () => {
  for (const as of ['folder', 'link'] as const) {
    it(`${as === 'folder' ? 'A' : 'B'}: a resume, the folder the apply made swapped for the team's ${as}`, async () => {
      await writeRepoFile(f.root, 'teamdir/team.md', TEAM);
      const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n'), create('newdir/b.md', 'b\n')]));
      await beginTransaction(f.root, plan, f.env);
      await applyStepAt(f.root, plan, 0, applyOpts(f, plan)); // killed once newdir/a.md was written
      await swap('newdir', 'aside', 'teamdir', as);
      const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
      if (as === 'link') expectStale(err, 'newdir/a.md', 'teamdir/a.md');
      else {
        expect(err).toBeInstanceOf(ApplyError);
        expect((err as Error).message.startsWith(`step 1 failed: ${REFUSED_CREATED('newdir')}; the rollback is not finished: `)).toBe(true);
      }
      expect(readdirSync(at(as === 'folder' ? 'newdir' : 'teamdir'))).toEqual(['team.md']); // nothing written into the team's folder
      await putBack('newdir', 'aside', 'teamdir', as);
      expect(await rollbackPending(f.root, f.env)).toEqual(['newdir/a.md']);
      expect(existsSync(at('newdir'))).toBe(false);
      expect(readFileSync(at('teamdir/team.md'), 'utf8')).toBe(TEAM);
    });
  }

  for (const as of ['folder', 'link'] as const) {
    it(`${as === 'folder' ? 'D' : 'E'}: a resume, a folder that was there when the apply began swapped for the team's ${as}`, async () => {
      await writeRepoFile(f.root, 'docs/x.md', 'x\n');
      await writeRepoFile(f.root, 'teamdocs/team.md', TEAM);
      const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
      await beginTransaction(f.root, plan, f.env); // killed before its first step: docs is recorded as it was
      await swap('docs', 'docs-aside', 'teamdocs', as);
      const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
      if (as === 'link') expectStale(err, 'docs/new/a.md', 'teamdocs/new/a.md');
      else {
        expect(err).toBeInstanceOf(ApplyError);
        // round 9, row 2: no step wrote anything, so the rollback has nothing to undo through the swapped docs, and finishes
        expect((err as Error).message).toBe(`step 1 failed: ${REFUSED_BEGUN('docs')}; the plan was rolled back (nothing needed restoring)`);
      }
      expect(readdirSync(at(as === 'folder' ? 'docs' : 'teamdocs'))).toEqual(['team.md']);
      await putBack('docs', 'docs-aside', 'teamdocs', as);
      expect(await rollbackPending(f.root, f.env)).toEqual([]);
      expect(existsSync(at('docs/new'))).toBe(false);
      expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
      expect(readFileSync(at('teamdocs/team.md'), 'utf8')).toBe(TEAM);
    });
  }

  it("F: no kill, a run step swaps the folder the apply made for the team's, and a later step would write into it", async () => {
    await writeRepoFile(f.root, 'teamdir/team.md', TEAM);
    const swapping = fakeRunner(async () => {
      await swap('newdir', 'aside', 'teamdir', 'folder');
      return 0;
    });
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n'), failingRun, create('newdir/b.md', 'b\n')], { packageManager: 'npm' }));
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swapping.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message.startsWith(`step 3 failed: ${REFUSED_CREATED('newdir')}; the rollback is not finished: `)).toBe(true);
    expect(readdirSync(at('newdir'))).toEqual(['team.md']);
    await putBack('newdir', 'aside', 'teamdir', 'folder');
    expect(await rollbackPending(f.root, f.env)).toEqual(['newdir/a.md']);
    expect(existsSync(at('newdir'))).toBe(false);
    expect(readFileSync(at('teamdir/team.md'), 'utf8')).toBe(TEAM);
  });
});

describe('row 2: a folder is known by its identity, whatever its spelling', () => {
  it('a plan that creates New/a.md and new/b.md applies, and rolls back cleanly, on a case-insensitive disk or not', async () => {
    mkdirSync(at('CaseProbe'));
    const insensitive = existsSync(at('caseprobe'));
    await rm(at('CaseProbe'), { recursive: true });
    const plan = await planned(f, draft('init', [create('New/a.md', 'a\n'), create('new/b.md', 'b\n'), failingRun], { packageManager: 'npm' }));
    const before = await readTree(f.root);
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe('step 3 failed: npm install exited with code 1; the plan was rolled back (restored New/a.md, new/b.md)');
    expect(await readTree(f.root)).toEqual(before);
    expect(existsSync(at('New')) || existsSync(at('new'))).toBe(false);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(readFileSync(at('New/a.md'), 'utf8')).toBe('a\n');
    expect(readFileSync(at('new/b.md'), 'utf8')).toBe('b\n');
    // one folder on a case-insensitive disk, two on a case-sensitive one
    expect(readdirSync(f.root).filter((n) => n.toLowerCase() === 'new').length).toBe(insensitive ? 1 : 2);
  });
});

describe.skipIf(process.platform === 'win32')('row 3: the debris sweep never removes a folder that is not the one the apply made', () => {
  it("the X2 swap with an empty team folder: it survives, is listed, and --rollback finishes once it is put back", async () => {
    mkdirSync(at('teamdir'));
    const swapping = fakeRunner(async () => {
      await swap('newdir', 'aside', 'teamdir', 'folder');
      return 1;
    });
    const plan = await planned(f, draft('init', [create('newdir/new.md', 'new\n'), failingRun], { packageManager: 'npm' }));
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swapping.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      // round 9, row 2: the team's empty folder holds no new.md, so there is nothing to undo there; the folder is listed
      "step 2 failed: npm install exited with code 1; the rollback is not finished: it restored nothing but couldn't restore " +
        `newdir: it isn't the folder the apply created; izzy-ds left it as it is; run ${cliAt(f.root)} apply --rollback`,
    );
    expect(existsSync(at('newdir'))).toBe(true); // the team's empty folder
    expect(readdirSync(at('newdir'))).toEqual([]);
    await putBack('newdir', 'aside', 'teamdir', 'folder');
    expect(await rollbackPending(f.root, f.env)).toEqual(['newdir/new.md']);
    expect(existsSync(at('newdir'))).toBe(false);
    expect(existsSync(at('teamdir'))).toBe(true);
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(realpathSync.native(f.root)).toBeTruthy();
  });
});
