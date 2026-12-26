import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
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
import { WITHOUT_MANIFEST, cliAt } from './helpers/printed.js';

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
const NEWDIR_LEFT = () =>
  "step 2 failed: npm install exited with code 1; the rollback is not finished: it restored nothing but couldn't restore newdir/new.md: " +
  "its folder newdir isn't the one the apply created; newdir: it isn't the folder the apply created; izzy-ds left it as it is; " +
  `run ${cliAt(f.root)} apply --rollback`; // round 10, row 1: the way out, which always finishes after a stop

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
    expect((err as Error).message).toBe(NEWDIR_LEFT());
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    await putBackAndRollBack();
  });

  it('X2: without a kill, a team folder swapped into the folder the apply made keeps its file', async () => {
    await writeRepoFile(f.root, 'teamdir/new.md', TEAM);
    const plan = await planned(f, draft('init', [createNew, failingRun], { packageManager: 'npm' }));
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swapIn().runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(NEWDIR_LEFT());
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
      // round 9, row 2: the team's docs/new/a.md is decided first, as the team's; round 10, row 1: it and the folder are
      // kept and listed, and the rollback finishes
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/new/a.md: changed since the apply stopped; izzy-ds kept your version " +
        "(the apply had created it). docs/new: it isn't the folder the apply created; izzy-ds left it as it is.",
    );
    expect(readFileSync(path.join(f.root, 'docs/new/a.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
    // the apply's own file went with the folder the team moved away, where no journaled path leads: it is left as it is
    expect(readFileSync(path.join(f.root, 'docs-aside/new/a.md'), 'utf8')).toBe('a\n');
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
    const real = () => realpathSync.native(f.root);
    const refusal = (rel: string, what: string) => `${rel} is ${what}; restore it, then run ${cliAt(f.root)} apply --rollback${rel === '.izzy-ds/manifest.json' ? WITHOUT_MANIFEST : ''}`;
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

    // Round 12, row 2 moves the staging copies out of the table above: a resume still refuses one that isn't a regular file,
    // but a rollback after the stop never refuses over a copy. It never opens one that isn't a regular file (a FIFO would
    // hang) or reads through a link: the file is kept with the reason, or, when it holds its version from before the apply
    // (the manifest, which the apply saves last), needs nothing.
    it('a staging copy as a FIFO: the resume refuses; --rollback keeps docs/guide.md with the reason and finishes', async () => {
      const plan = await crashedWithManifest();
      const rel = `${stagingDir(plan.digest)}/docs/guide.md`;
      const abs = path.join(f.root, rel);
      await rm(abs);
      fifo(abs);
      const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
      expect(err).toMatchObject({ name: 'PlanError', code: 'ownership', message: refusal(rel, 'not a regular file') });
      expect(((await rollbackPending(f.root, f.env).catch((e: unknown) => e)) as Error).message).toBe(
        "the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/guide.md: its copy from before the apply changed; izzy-ds left it as it is.",
      );
      expect(readFileSync(path.join(f.root, 'docs/guide.md'), 'utf8')).toBe('edited\n');
    });

    it('the staged manifest copy as a link to the same bytes: never read through; the manifest needs nothing, and --rollback finishes', async () => {
      const plan = await crashedWithManifest();
      const abs = path.join(f.root, `${stagingDir(plan.digest)}/.izzy-ds/manifest.json`);
      const manifest = readFileSync(path.join(f.root, '.izzy-ds/manifest.json'), 'utf8');
      await copyFile(abs, path.join(f.root, 'same-manifest.json'));
      await rm(abs);
      await symlink(path.join(f.root, 'same-manifest.json'), abs);
      expect(await rollbackPending(f.root, f.env)).toEqual(['docs/guide.md']);
      expect(readFileSync(path.join(f.root, '.izzy-ds/manifest.json'), 'utf8')).toBe(manifest);
      expect(readFileSync(path.join(f.root, 'same-manifest.json'), 'utf8')).toBe(manifest);
    });
  });
});

// The ruling on round 5's open case, as round 6 makes it: the apply makes each folder level under a temporary name
// (mkdirSafe's placing), records its identity per user, and only then renames it into place, before anything is written
// into it. A run killed before the rename leaves only an empty temp folder, which the debris sweep removes by its name;
// a folder at a planned name that izzy-ds has no record of making is never its own (round 6, row 3): nothing is written
// into it, nothing in it is deleted, and a rollback lists it as left.
describe.skipIf(process.platform === 'win32')('a folder is recorded before it stands at its name', () => {
  const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
  const NOT_RECORDED = "newdir: it wasn't there when the apply began, and izzy-ds has no record of making it";
  const tempsIn = (dir: string) => readdirSync(dir).filter((n) => /^\.izzy-tmp-[0-9a-f]{16}$/.test(n));
  // Runs `plan`'s apply and stops it, as a kill would, at the first call `match` picks.
  async function killedAt(plan: Plan, match: (op: string, args: readonly string[]) => boolean, after: boolean): Promise<void> {
    const { stopped } = await stopAt(scope(), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, plan)), match);
    expect(stopped).toBe(true);
    expect(existsSync(path.join(f.root, 'newdir/new.md'))).toBe(false);
  }
  // the temp folder newdir is made under, in the root
  const madeTemp = (op: string, args: readonly string[]) =>
    op === 'mkdir' && path.dirname(args[0] ?? '') === realpathSync.native(f.root) && /^\.izzy-tmp-[0-9a-f]{16}$/.test(path.basename(args[0] ?? ''));
  const placedNewdir = (op: string, args: readonly string[]) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}newdir`);
  const openInNewdir = (op: string, args: readonly string[]) => op === 'open' && (args[0] ?? '').includes(`${path.sep}newdir${path.sep}.izzy-tmp-`);
  let undo: () => void;
  beforeEach(() => {
    undo = selfReadsAsDead(); // the stopped run never releases the apply lock: its owner reads as gone, as a killed one would
  });
  afterEach(() => undo());

  it("killed right after the temp folder is made: --rollback removes it, and a team folder put at newdir meanwhile is listed, never touched", async () => {
    await writeRepoFile(f.root, 'teamdir/new.md', TEAM);
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, madeTemp, true);
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false); // never at its name unrecorded
    expect(tempsIn(f.root)).toHaveLength(1);
    await rename(path.join(f.root, 'teamdir'), path.join(f.root, 'newdir'));
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir/new.md: changed since the apply stopped; izzy-ds kept your version " +
        `(the apply had created it). ${NOT_RECORDED}; it holds files izzy-ds never wrote; izzy-ds left it as it is.`,
    );
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe(TEAM);
    expect(tempsIn(f.root)).toEqual([]); // izzy-ds's own temp folder, by its name
    await rename(path.join(f.root, 'newdir'), path.join(f.root, 'teamdir'));
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(readFileSync(path.join(f.root, 'teamdir/new.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('killed after the record, before the folder is renamed into place: --rollback leaves nothing behind', async () => {
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, placedNewdir, false);
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(tempsIn(f.root)).toEqual([]);
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('killed after the folder is placed, before the file is written, a team folder swapped in: --rollback names it and lists it', async () => {
    await writeRepoFile(f.root, 'teamdir/new.md', TEAM);
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, openInNewdir, false);
    await rename(path.join(f.root, 'newdir'), path.join(f.root, 'aside'));
    await rename(path.join(f.root, 'teamdir'), path.join(f.root, 'newdir'));
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      // round 10, row 1: the team's newdir/new.md and the folder are kept and listed, and the rollback finishes
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir/new.md: changed since the apply stopped; izzy-ds kept your version " +
        "(the apply had created it). newdir: it isn't the folder the apply created; izzy-ds left it as it is.",
    );
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('a resume after a kill before the folder was placed makes it afresh and applies, leaving no temp folder', async () => {
    const plan = await planned(f, draft('init', [createNew]));
    await killedAt(plan, madeTemp, true);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(readFileSync(path.join(f.root, 'newdir/new.md'), 'utf8')).toBe('new\n');
    expect(tempsIn(f.root)).toEqual([]);
  });

  it('the folder a resume makes afresh is recorded: a later failure rolls its file and the folder back', async () => {
    const plan = await planned(f, draft('init', [createNew, failingRun], { packageManager: 'npm' }));
    await killedAt(plan, madeTemp, true);
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe('step 2 failed: npm install exited with code 1; the plan was rolled back (restored newdir/new.md)');
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
    expect(tempsIn(f.root)).toEqual([]);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  for (const [what, files] of [['holds files', { 'team.md': TEAM }], ['is empty', {}]] as const) {
    it(`a resume writes nothing into a folder at newdir izzy-ds has no record of making, when it ${what}, and the rollback lists it`, async () => {
      const plan = await planned(f, draft('init', [createNew]));
      await killedAt(plan, madeTemp, true);
      mkdirSync(path.join(f.root, 'newdir'));
      for (const [name, text] of Object.entries(files)) await writeRepoFile(f.root, `newdir/${name}`, text);
      const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApplyError);
      const why = Object.keys(files).length > 0 ? 'holds files' : 'empty';
      const refused = why === 'holds files' ? '; it holds files izzy-ds never wrote, so izzy-ds writes nothing into it' : ', so izzy-ds writes nothing into it';
      const listed = `${NOT_RECORDED}${why === 'holds files' ? '; it holds files izzy-ds never wrote' : ''}; izzy-ds left it as it is`;
      expect((err as Error).message).toBe(
        `step 1 failed: newdir wasn't there when the apply began, and izzy-ds has no record of making it${refused}; ` +
          `the rollback is not finished: it restored nothing but couldn't restore ${listed}; run ${cliAt(f.root)} apply --rollback`,
      );
      expect(existsSync(path.join(f.root, 'newdir/new.md'))).toBe(false);
      expect(readdirSync(path.join(f.root, 'newdir')).sort()).toEqual(Object.keys(files));
      // the way out it names (round 10, row 1): the folder is kept and listed, and the rollback finishes
      const kept = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
      expect((kept as Error).message).toBe(`the rollback finished, but izzy-ds kept what it couldn't safely undo: ${listed}.`);
      expect(readdirSync(path.join(f.root, 'newdir')).sort()).toEqual(Object.keys(files));
      expect((await loadJournal(f.root)).pending).toBeNull();
      expect(tempsIn(f.root)).toEqual([]);
    });
  }
});
