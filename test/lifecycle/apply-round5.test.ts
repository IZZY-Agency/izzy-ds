import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { PlanError, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';

// Task 3, round 5 (task-3-round5.md), rows 3 and 4, with the round-4 re-reviewer's repros X2, X3 and X6. Every repo,
// folder, link, FIFO, plan and file below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const failingRun: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const createNew: ApplyStep = { kind: 'create', path: 'newdir/new.md', contents: 'new\n', owner: 'project' };
const TEAM = "the team's file\n";

// A run step that moves the folder the apply created aside, puts the team's folder in its place, and fails.
const swapIn = () =>
  fakeRunner(async () => {
    await rename(path.join(f.root, 'newdir'), path.join(f.root, 'aside'));
    await rename(path.join(f.root, 'teamdir'), path.join(f.root, 'newdir'));
    return 1;
  });
const NEWDIR_LEFT =
  "step 2 failed: npm install exited with code 1; the rollback is not finished: it restored nothing but couldn't restore newdir/new.md: " +
  "its folder newdir isn't the one the apply created; fix that, then run izzy-ds apply --rollback";

// Once the folders are back where the apply left them, --rollback finishes: the created file and folder go, the team's stay.
async function putBackAndRollBack(): Promise<void> {
  await rename(path.join(f.root, 'newdir'), path.join(f.root, 'teamdir'));
  await rename(path.join(f.root, 'aside'), path.join(f.root, 'newdir'));
  expect(await rollbackPending(f.root, f.env)).toEqual(['newdir/new.md']);
  expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
  expect(readFileSync(path.join(f.root, 'teamdir/new.md'), 'utf8')).toBe(TEAM);
  expect((await loadJournal(f.root)).pending).toBeNull();
}

describe.skipIf(process.platform === 'win32')('row 3: a folder the apply created is known by its identity, on a resume too', () => {
  it('X3: resumed after a kill once the file was written, a team folder swapped into newdir keeps its file', async () => {
    await writeRepoFile(f.root, 'teamdir/new.md', TEAM);
    const plan = await planned(f, draft('init', [createNew, failingRun], { packageManager: 'npm' }));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan)); // the killed run: newdir/new.md written, its step not saved done
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swapIn().runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(NEWDIR_LEFT);
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    await putBackAndRollBack();
  });

  it('X2: without a kill, a team folder swapped into the folder the apply made keeps its file', async () => {
    await writeRepoFile(f.root, 'teamdir/new.md', TEAM);
    const plan = await planned(f, draft('init', [createNew, failingRun], { packageManager: 'npm' }));
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swapIn().runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(NEWDIR_LEFT);
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    await putBackAndRollBack();
  });
});

describe.skipIf(process.platform === 'win32')('row 4: each guard has a test that fails without it', () => {
  it('the begin-time segments: killed once the file was written, an existing folder swapped, --rollback leaves the team file', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'teamdocs/new/a.md', TEAM);
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' }]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan)); // killed: docs/new/a.md written, its step not saved done
    // docs existed when the apply began; the team's folder, which holds a new/a.md of its own, takes its place
    await rename(path.join(f.root, 'docs'), path.join(f.root, 'docs-aside'));
    await rename(path.join(f.root, 'teamdocs'), path.join(f.root, 'docs'));
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      "the rollback is not finished: it restored nothing but couldn't restore docs/new/a.md: its folder docs isn't the one that was there when the apply began; " +
        'fix that, then run izzy-ds apply --rollback',
    );
    expect(readFileSync(path.join(f.root, 'docs/new/a.md'), 'utf8')).toBe(TEAM);
    await rename(path.join(f.root, 'docs'), path.join(f.root, 'teamdocs'));
    await rename(path.join(f.root, 'docs-aside'), path.join(f.root, 'docs'));
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/new/a.md']);
    expect(existsSync(path.join(f.root, 'docs/new'))).toBe(false);
    expect(readFileSync(path.join(f.root, 'teamdocs/new/a.md'), 'utf8')).toBe(TEAM);
  });

  describe('X6: a state file that is not a regular file, or is a link, is refused by both recoveries before it is read', () => {
    const editGuide: ApplyStep = { kind: 'integrate', path: 'docs/guide.md', before: 'docs guide\n', after: 'edited\n', description: 'edit' };
    // A transaction killed after its first step, over a repo whose manifest exists (an earlier plan created a kit file).
    async function crashedWithManifest(): Promise<Plan> {
      const first = await planned(f, draft('init', [{ kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit' }], { phase: 'first' }));
      await applyPlan(f.root, applyOpts(f, first));
      await writeRepoFile(f.root, 'docs/guide.md', 'docs guide\n');
      const plan = await planned(f, draft('init', [editGuide]));
      await beginTransaction(f.root, plan, f.env);
      await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
      return plan;
    }
    const fifo = (abs: string) => execFileSync('mkfifo', [abs]);
    const real = () => realpathSync(f.root);
    const refusal = (rel: string, what: string) => `${rel} is ${what}; restore it, then run izzy-ds apply --rollback`;
    interface Case {
      name: string;
      rel: (plan: Plan) => string;
      plant: (abs: string) => Promise<unknown>;
      what: () => string;
      applyToo: boolean; // a resumed apply reads it too; the staged manifest is read only by a rollback
    }
    const cases: Case[] = [
      { name: 'journal.json as a FIFO', rel: () => '.izzy-ds/journal.json', plant: async (abs) => fifo(abs), what: () => 'not a regular file', applyToo: true },
      {
        name: 'manifest.json as a link',
        rel: () => '.izzy-ds/manifest.json',
        plant: async (abs) => {
          await copyFile(`${abs}.aside`, path.join(f.root, 'elsewhere-manifest.json'));
          await symlink('../elsewhere-manifest.json', abs);
        },
        what: () => `a link to ${real()}/elsewhere-manifest.json`,
        applyToo: true,
      },
      { name: 'manifest.json as a folder', rel: () => '.izzy-ds/manifest.json', plant: (abs) => mkdir(abs), what: () => 'not a regular file', applyToo: true },
      { name: 'plan.diff as a link', rel: () => '.izzy-ds/plan.diff', plant: (abs) => symlink('../docs/guide.md', abs), what: () => `a link to ${real()}/docs/guide.md`, applyToo: true },
      { name: 'a staging copy as a FIFO', rel: (plan) => `${stagingDir(plan.digest)}/docs/guide.md`, plant: async (abs) => fifo(abs), what: () => 'not a regular file', applyToo: true },
      {
        name: 'the staged manifest copy as a link to the same bytes',
        rel: (plan) => `${stagingDir(plan.digest)}/.izzy-ds/manifest.json`,
        plant: async (abs) => {
          await copyFile(`${abs}.aside`, path.join(f.root, 'same-manifest.json'));
          await symlink(path.join(f.root, 'same-manifest.json'), abs);
        },
        what: () => `a link to ${real()}/same-manifest.json`,
        applyToo: false,
      },
    ];
    for (const c of cases) {
      it(c.name, async () => {
        const plan = await crashedWithManifest();
        const rel = c.rel(plan);
        const abs = path.join(f.root, rel);
        await rename(abs, `${abs}.aside`);
        await c.plant(abs);
        const before = await readTree(f.root);
        const attempts = c.applyToo ? [() => applyPlan(f.root, applyOpts(f, plan)), () => rollbackPending(f.root, f.env)] : [() => rollbackPending(f.root, f.env)];
        for (const attempt of attempts) {
          const err = await attempt().catch((e: unknown) => e);
          expect(err).toBeInstanceOf(PlanError);
          expect(err).toMatchObject({ code: 'ownership' });
          expect((err as Error).message).toBe(refusal(rel, c.what()));
        }
        expect(await readTree(f.root)).toEqual(before);
        await rm(abs, { recursive: true, force: true });
        await rename(`${abs}.aside`, abs);
        expect(await rollbackPending(f.root, f.env)).toEqual(['docs/guide.md']);
        expect(readFileSync(path.join(f.root, 'docs/guide.md'), 'utf8')).toBe('docs guide\n');
      });
    }
  });
});

// The coordinator's ruling on round 5's open case: the apply makes each folder level with mkdirSafe and records it, per
// user, before anything is written into it. A run killed between the mkdir and the record leaves an empty folder nothing
// recorded and nothing was written into: a rollback never deletes into it, and lists it as left when it isn't empty.
describe.skipIf(process.platform === 'win32')('a folder is recorded before anything is written into it', () => {
  const scope = () => [f.root, realpathSync(f.root), f.home, realpathSync(f.home)];
  const UNRECORDED =
    "newdir: it wasn't there when the apply began, and izzy-ds has no record of making it; it holds files izzy-ds never wrote, so izzy-ds deleted nothing in it";
  // Runs `plan`'s apply and stops it, as a kill would, at the first call `match` picks.
  async function killedAt(plan: Plan, match: (op: string, args: readonly string[]) => boolean, after: boolean): Promise<void> {
    const { stopped } = await stopAt(scope(), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, plan)), match);
    expect(stopped).toBe(true);
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(true);
    expect(existsSync(path.join(f.root, 'newdir/new.md'))).toBe(false);
  }
  const madeNewdir = (op: string, args: readonly string[]) => op === 'mkdir' && (args[0] ?? '').endsWith(`${path.sep}newdir`);
  const openInNewdir = (op: string, args: readonly string[]) => op === 'open' && (args[0] ?? '').includes(`${path.sep}newdir${path.sep}.izzy-tmp-`);
  const swapTeamIn = async () => {
    await rename(path.join(f.root, 'newdir'), path.join(f.root, 'aside'));
    await rename(path.join(f.root, 'teamdir'), path.join(f.root, 'newdir'));
  };
  let undo: () => void;
  beforeEach(() => {
    undo = selfReadsAsDead(); // the stopped run never releases the apply lock: its owner reads as gone, as a killed one would
  });
  afterEach(() => undo());

  it('killed between the mkdir and its record, a team folder swapped in: --rollback deletes nothing of the team\'s and lists the folder', async () => {
    await writeRepoFile(f.root, 'teamdir/new.md', TEAM);
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, madeNewdir, true);
    await swapTeamIn();
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(`the rollback is not finished: it restored nothing but couldn't restore ${UNRECORDED}; fix that, then run izzy-ds apply --rollback`);
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    // the team's folder back where it was, the empty one izzy-ds made back in place: --rollback removes it and finishes
    await rename(path.join(f.root, 'newdir'), path.join(f.root, 'teamdir'));
    await rename(path.join(f.root, 'aside'), path.join(f.root, 'newdir'));
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
    expect(readFileSync(path.join(f.root, 'teamdir/new.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('killed after the record, before the file is written, a team folder swapped in: --rollback names it as not the one the apply made', async () => {
    await writeRepoFile(f.root, 'teamdir/new.md', TEAM);
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, openInNewdir, false);
    await swapTeamIn();
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      "the rollback is not finished: it restored nothing but couldn't restore newdir/new.md: its folder newdir isn't the one the apply created; fix that, then run izzy-ds apply --rollback",
    );
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe(TEAM);
  });

  it('a resume takes the empty folder the killed run made as its own, records it and applies', async () => {
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, madeNewdir, true);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe('new\n');
  });

  it('the folder a resume takes as its own is recorded: a later failure rolls its file and the folder back', async () => {
    const plan = await planned(f, draft('init', [createNew, failingRun], { packageManager: 'npm' }));
    await killedAt(plan, madeNewdir, true);
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe('step 2 failed: npm install exited with code 1; the plan was rolled back (restored newdir/new.md)');
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('a resume writes nothing into that folder once something else is in it, and the rollback lists it', async () => {
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, madeNewdir, true);
    await writeRepoFile(f.root, 'newdir/team.md', TEAM);
    const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      "step 1 failed: newdir wasn't there when the apply began, and izzy-ds has no record of making it; it holds files izzy-ds never wrote, so izzy-ds writes nothing into it; " +
        `the rollback is not finished: it restored nothing but couldn't restore ${UNRECORDED}; fix that, then run izzy-ds apply --rollback`,
    );
    expect(existsSync(path.join(f.root, 'newdir/new.md'))).toBe(false);
    expect(readFileSync(path.join(f.root, 'newdir/team.md'), 'utf8')).toBe(TEAM);
    await rm(path.join(f.root, 'newdir/team.md'));
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
  });
});
