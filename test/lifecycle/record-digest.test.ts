// Issue #207: a kit file whose bytes are what the plan would write, while the manifest holds the digest of an earlier
// rendering (a team changed it by hand into what the kit writes now). It is the kit's file, so the plan carries a `record`
// step: apply records the digest and writes no byte of the file. What the step must hold is the issue's four findings. The
// web workflow stands for every kit file here, since all of them take this path; the skill file stands for one an agent
// folder's link may lead to. Repos, records and dates are test inputs; the workflow is what the installer renders.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWebWorkflow } from '../../src/adapters/web/install.js';
import { loadCompat } from '../../src/core/compat.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { assertPlanAllowed } from '../../src/lifecycle/plan/ownership.js';
import { planDigest, planShapeProblem, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { digestInPlace, type RecordStep } from '../../src/lifecycle/plan/recorded.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { oneName } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { TODAY, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

const WORKFLOW = '.github/workflows/izzy-ds-web.yml';
const SKILL = '.claude/skills/izzy-ds/SKILL.md';
const SOURCE = 'templates/workflow.yml'; // test input
const LONG_AGO = new Date('2026-01-02T03:04:05Z');
const noteFor = (p: string) =>
  `no byte of ${p} changes: it already holds what izzy-ds would write. For it, apply changes ${MANIFEST_PATH} alone, a file of this repository, which then records the file's digest; commit that change`;

let f: Fixture;
let now = ''; // what the kit writes now
let before = ''; // an earlier rendering, which the manifest records
beforeEach(async () => {
  f = await makeFixture();
  const image = (await loadCompat()).tools['playwright-image']!;
  now = renderWebWorkflow('npm', '.', image);
  before = renderWebWorkflow('pnpm', '.', image);
  expect(now).not.toBe(before);
});
afterEach(async () => {
  await releaseStops();
  await dropFixture(f);
});

const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const text = (rel: string) => readFileSync(at(rel), 'utf8');
const create = (p: string = WORKFLOW, contents: string = now): ApplyStep => ({ kind: 'create', path: p, contents, owner: 'kit', source: SOURCE });
const record = (p: string = WORKFLOW, contents: string = now, was: string = before, real: string = p) => ({
  kind: 'record',
  path: p,
  digest: sha256(contents),
  source: SOURCE,
  was: { digest: sha256(was), source: null },
  real, // where the path leads: itself, when no agent folder's link is on it
});
const plan = (...steps: ApplyStep[]) => planned(f, draft('update', steps, { packageManager: 'npm' }));
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const entry = async (p: string = WORKFLOW) => (await loadManifest(f.root)).files[p];
const setEntry = async (e: { digest: string; source: string | null } | null, p: string = WORKFLOW) => {
  const m = await loadManifest(f.root);
  const { [p]: _old, ...rest } = m.files;
  await saveManifest(f.root, { ...m, files: e === null ? rest : { ...rest, [p]: e } });
};
const recorded = (contents: string, p: string = WORKFLOW) => setEntry({ digest: sha256(contents), source: null }, p);
const onDisk = async (contents: string, p: string = WORKFLOW) => {
  await writeRepoFile(f.root, p, contents);
  utimesSync(at(p), LONG_AGO, LONG_AGO);
};
/** The file as it stands: its bytes, its time and which file it is (a write through a rename gives another). */
const file = (p: string = WORKFLOW) => {
  const s = statSync(at(p));
  return { text: text(p), mtime: s.mtimeMs, ino: s.ino };
};
const caught = (p: Promise<unknown>): Promise<unknown> => p.then((r) => r, (e: unknown) => e);
const nothing = (p: Plan) => ({ steps: p.steps, conflicts: p.conflicts, notes: p.notes });
const NOTHING = { steps: [], conflicts: [], notes: [] };

describe('a kit file that already holds the new output, recorded at an older one', () => {
  beforeEach(async () => {
    await onDisk(now);
    await recorded(before);
  });

  it('is planned as a record step with the entry it expects, and both texts say that no byte changes', async () => {
    const p = await plan(create());
    expect(p.conflicts).toEqual([]);
    expect(p.steps).toEqual([record()]);
    expect(p.base).toMatchObject({ [WORKFLOW]: sha256(now) });
    expect(p.notes).toEqual([noteFor(WORKFLOW)]);
    const diff = await renderPlanDiff(f.root, p);
    expect(diff).toContain(`- ${noteFor(WORKFLOW)}\n`);
    expect(diff).toContain(`# record ${WORKFLOW}: no byte of it changes; its digest in ${MANIFEST_PATH} goes from ${sha256(before)} to ${sha256(now)}\n`);
    expect(diff).not.toMatch(/^(@@|---|\+\+\+)/m);
    expect(diff).not.toContain('(no file changes)');
  });

  it('apply records the digest and the source, and leaves the file as it is; the next plan has nothing to do', async () => {
    const was = file();
    const p = await plan(create());
    expect(await applyPlan(f.root, applyOpts(f, p))).toMatchObject({ status: 'applied', applied: 1, ran: [] });
    expect(await entry()).toEqual({ digest: sha256(now), source: SOURCE });
    expect(file()).toEqual(was);
    const e = (await loadJournal(f.root)).entries.at(-1)!;
    expect({ edits: e.edits, created: e.created, deleted: e.deleted }).toEqual({ edits: [], created: [], deleted: [] });
    expect(nothing(await plan(create()))).toEqual(NOTHING);
  });

  it('an apply that a later step ends leaves the manifest at the old digest, and the file as it is', async () => {
    const was = file();
    const manifest = text(MANIFEST_PATH);
    const p = await plan(create(), install);
    expect(p.steps).toEqual([record(), install]);
    const err = await caught(applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(async () => 1).runner })));
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).restored).toEqual([]);
    expect(text(MANIFEST_PATH)).toBe(manifest);
    expect(file()).toEqual(was);
  });

  // the rule of every run step, which plan.diff states ("don't edit files while it runs"): what changes meanwhile is the command's
  // review 1 of #222, finding 3: the plan writes nothing there, so a change made while a command runs is not the apply's
  it.each([
    ['fails', 1],
    ['succeeds', 0],
  ])("the team's save of the file while a command runs that %s ends the apply, is named, and stays", async (_name, code) => {
    const other = '.agents/skills/izzy-ds/SKILL.md';
    await onDisk('skill 1\n', other);
    await recorded('skill 1\n', other);
    const p = await plan(create(), create(other, 'skill 2\n'), install);
    expect(p.steps.map((s) => s.kind)).toEqual(['record', 'create', 'run']);
    const edited = `${now}# a line of the team's\n`;
    const { runner } = fakeRunner(async () => (await onDisk(edited), code));
    const err = await caught(applyPlan(f.root, applyOpts(f, p, { runner })));
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).message).toContain(`${WORKFLOW} changed while izzy-ds was applying the plan`);
    if (code !== 0) expect((err as ApplyError).message).toContain('npm install exited with code 1');
    expect((err as ApplyError).message).toContain('izzy-ds kept the changed bytes; if `npm install` changed it, that command must leave the file as it is before the plan can be made again');
    expect((err as ApplyError).restored).toEqual([other]); // what the plan wrote, and nothing else
    expect(text(WORKFLOW)).toBe(edited);
    expect(text(other)).toBe('skill 1\n');
    expect((await entry())?.digest).toBe(sha256(before));
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  // finding 4: the install may change its own lockfile, never another file of that name
  it("a recorded file named as a lockfile is not the install's to change", async () => {
    const nested = '.izzy-ds/android/yarn.lock';
    await onDisk('lock 2\n', nested);
    await recorded('lock 1\n', nested);
    const p = await plan(create(nested, 'lock 2\n'), install);
    expect(p.steps.map((s) => s.kind)).toEqual(['record', 'run']);
    const { runner } = fakeRunner(async () => (await onDisk('lock 3\n', nested), 0));
    const err = await caught(applyPlan(f.root, applyOpts(f, p, { runner })));
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).message).toContain(`${nested} changed while izzy-ds was applying the plan`);
    expect(text(nested)).toBe('lock 3\n');
    expect((await entry(nested))?.digest).toBe(sha256('lock 1\n'));
  });

  it("the team's edit of it after the apply was killed is never recorded over, and --rollback leaves it", async () => {
    const undo = selfReadsAsDead();
    try {
      const p = await plan(create());
      const manifestTemp = tempNameFor(p.digest, 'file', MANIFEST_PATH);
      const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
      const stop = await stopAt(scope, { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), (op, args) => op === 'open' && (args[0] ?? '').endsWith(manifestTemp));
      expect(stop.stopped).toBe(true);
      const edited = `${now}# a line of the team's\n`;
      await onDisk(edited);
      expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ name: 'PlanError', code: 'stale' });
      expect(await rollbackPending(f.root, f.env)).toEqual([]);
      expect(text(WORKFLOW)).toBe(edited);
      expect((await entry())?.digest).toBe(sha256(before));
      expect((await loadJournal(f.root)).pending).toBeNull();
    } finally {
      undo();
    }
  });

  it('is recorded once when a plan names it twice', async () => {
    const p = await plan(create(), create());
    expect(p.steps).toEqual([record()]);
    expect(p.notes).toEqual([noteFor(WORKFLOW)]);
  });

  it("goes through the planner's skip as the step it was drafted as", async () => {
    const asked: ApplyStep[] = [];
    const p = await planned(f, draft('update', [create()], { skip: (s) => (asked.push(s), true) }));
    expect(asked).toEqual([create()]);
    expect(nothing(p)).toEqual(NOTHING);
  });

  it('an applied plan that is run again after the manifest went back is stale, never "already applied"', async () => {
    const p = await plan(create());
    await applyPlan(f.root, applyOpts(f, p));
    await recordPlan(f.root, p, f.env);
    await writePlan(f.root, p); // the plan file is back, as from a copy
    expect((await applyPlan(f.root, applyOpts(f, p))).status).toBe('already-applied');
    await recordPlan(f.root, p, f.env);
    await writePlan(f.root, p);
    await recorded(before);
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ name: 'PlanError', code: 'stale' });
    expect(await entry()).toEqual({ digest: sha256(before), source: null });
  });
});

describe('only finalizePlan makes a record step', () => {
  beforeEach(async () => {
    await onDisk(now);
    await recorded(before);
  });

  it('a draft that brings one, as an adapter could, is refused', async () => {
    const d = draft('update', [record() as unknown as ApplyStep]);
    expect(await caught(finalizePlan(f.root, d, undefined, f.env))).toMatchObject({ name: 'PlanError', code: 'invalid', message: expect.stringContaining('record') });
  });

  it('a plan file that brings one for a path that is not a kit file is refused, and nothing is recorded', async () => {
    await onDisk('team\n', 'docs/team.md');
    const p = await plan(create());
    const { digest: _digest, ...body } = { ...p, steps: [{ ...record('docs/team.md', 'team\n'), was: { digest: sha256('x'), source: null } }] as unknown as ApplyStep[], base: { 'docs/team.md': sha256('team\n') } };
    const forged = { ...body, digest: planDigest(body) } as Plan;
    await recordPlan(f.root, forged, f.env);
    expect(await caught(writePlan(f.root, forged).then(() => applyPlan(f.root, applyOpts(f, forged))))).toBeInstanceOf(Error);
    expect(await entry('docs/team.md')).toBeUndefined();
  });

  it('the plan schema takes one only for a kit-authored path, with whole digests', () => {
    const problem = (over: object) => planShapeProblem({ version: 1, command: 'update', phase: 'update', kitVersion: '0.0.0', createdAt: '2026-12-25', packageManager: null, packageDir: '.', steps: [{ ...record(), ...over }], conflicts: [], hooks: [], notes: [], next: [], base: {}, digest: 'x' });
    expect(problem({})).toBeNull();
    expect(problem({ path: '.github/work flows/é.yml' })).toMatch(/^steps\.0\.path: /);
    expect(problem({ digest: 'sha256:12' })).toMatch(/^steps\.0\.digest: /);
    expect(problem({ was: { digest: sha256('x') } })).toMatch(/^steps\.0\.was\.source: /);
    expect(problem({ was: undefined })).toMatch(/^steps\.0\.was: /);
    expect(problem({ real: undefined })).toMatch(/^steps\.0\.real: /);
    expect(problem({ contents: 'x' })).toMatch(/^steps\.0: /);
  });

  it("a plan file whose step digest isn't the one its base holds is refused, and nothing is recorded", async () => {
    await onDisk(now);
    await recorded(before);
    const { digest: _digest, ...body } = await plan(create());
    const wrong = { ...body, steps: [{ ...record(), digest: sha256('a third text (test input)') }] as ApplyStep[] };
    const forged = { ...wrong, digest: planDigest(wrong) } as Plan;
    await recordPlan(f.root, forged, f.env);
    await writePlan(f.root, forged);
    expect(await caught(applyPlan(f.root, applyOpts(f, forged)))).toMatchObject({ name: 'PlanError', code: 'invalid', message: expect.stringContaining(WORKFLOW) });
    expect((await entry())?.digest).toBe(sha256(before));
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('remove, sync and migrate may not record', async () => {
    for (const command of ['remove', 'sync', 'migrate'] as const) {
      expect(await caught(finalizePlan(f.root, draft(command, [create()]), undefined, f.env)), command).toMatchObject({ name: 'OwnershipError' });
    }
  });
});

describe("finding 1: the manifest's entry is part of the plan", () => {
  let p: Plan;
  beforeEach(async () => {
    await onDisk(now);
    await recorded(before);
    p = await plan(create());
  });

  it.each([
    ['is gone (another branch, the same workflow bytes)', async () => setEntry(null)],
    ['holds another digest', async () => setEntry({ digest: sha256('a third text (test input)'), source: null })],
    ['holds another source', async () => setEntry({ digest: sha256(before), source: 'templates/other.yml' })],
    ['holds the new digest already', async () => setEntry({ digest: sha256(now), source: SOURCE })],
  ])('the plan is stale when the entry %s', async (_name, change) => {
    await change();
    const manifest = text(MANIFEST_PATH);
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(MANIFEST_PATH) });
    expect(text(MANIFEST_PATH)).toBe(manifest);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('a plan whose entry changed before it is published is stale, and no plan file is written', async () => {
    rmSync(at('.izzy-ds/plan.json'));
    await setEntry(null);
    expect(await caught(writePlan(f.root, p, f.env))).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(`${MANIFEST_PATH} changed while it was planned`) });
    expect(existsSync(at('.izzy-ds/plan.json'))).toBe(false);
  });

  it('an entry that changes while the apply runs fails it, and is left as it was changed or put back, never recorded over', async () => {
    const q = await plan(create(), install);
    const { runner } = fakeRunner(async () => (await setEntry(null), 0));
    expect(await caught(applyPlan(f.root, applyOpts(f, q, { runner })))).toBeInstanceOf(ApplyError);
    expect((await entry())?.digest).not.toBe(sha256(now));
  });
});

// a link is made without rights on macOS and Linux only (apply-links.test.ts)
describe.skipIf(process.platform === 'win32')('finding 2: the target is checked again, though nothing is written', () => {
  const outside = 'docs/copy.yml';
  const linkTo = (p: string, target: string) => {
    rmSync(at(p), { recursive: true });
    symlinkSync(path.relative(path.dirname(at(p)), at(target)), at(p));
  };
  beforeEach(async () => {
    await onDisk(now);
    await recorded(before);
    await onDisk(now, outside);
  });

  it('a link to a file of the same bytes, made after planning, is refused and not recorded', async () => {
    const p = await plan(create());
    linkTo(WORKFLOW, outside);
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(WORKFLOW) });
    expect((await entry())?.digest).toBe(sha256(before));
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('a folder on its path that is a link now is refused too', async () => {
    const p = await plan(create());
    await onDisk(now, 'docs/workflows/izzy-ds-web.yml');
    linkTo('.github/workflows', 'docs/workflows');
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toBeInstanceOf(Error);
    expect((await entry())?.digest).toBe(sha256(before));
  });

  it('a link made while the apply runs is refused before the record is saved', async () => {
    const p = await plan(create(), install);
    const { runner } = fakeRunner(async () => (linkTo(WORKFLOW, outside), 0));
    expect(await caught(applyPlan(f.root, applyOpts(f, p, { runner })))).toBeInstanceOf(ApplyError);
    expect((await entry())?.digest).toBe(sha256(before));
    expect(lstatSync(at(WORKFLOW)).isSymbolicLink()).toBe(true); // the team's: the rollback writes nothing there
  });

  it('a resumed apply checks it again, though the step is done', async () => {
    const undo = selfReadsAsDead();
    try {
      const p = await plan(create());
      const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
      const manifestTemp = tempNameFor(p.digest, 'file', MANIFEST_PATH);
      const stop = await stopAt(scope, { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), (op, a) => op === 'open' && (a[0] ?? '').endsWith(manifestTemp));
      expect(stop.stopped).toBe(true);
      linkTo(WORKFLOW, outside);
      expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toBeInstanceOf(Error);
      expect((await entry())?.digest).toBe(sha256(before));
      if ((await loadJournal(f.root)).pending !== null) await rollbackPending(f.root, f.env);
      expect((await entry())?.digest).toBe(sha256(before));
      expect(lstatSync(at(WORKFLOW)).isSymbolicLink()).toBe(true);
    } finally {
      undo();
    }
  });

  it("an agent folder's documented link stays allowed", async () => {
    mkdirSync(at('.agents'), { recursive: true });
    symlinkSync('.agents', at('.claude'));
    await onDisk('skill 2\n', SKILL);
    await recorded('skill 1\n', SKILL);
    const p = await plan(create(SKILL, 'skill 2\n'));
    expect(p.steps).toEqual([record(SKILL, 'skill 2\n', 'skill 1\n', '.agents/skills/izzy-ds/SKILL.md')]);
    expect((await applyPlan(f.root, applyOpts(f, p))).status).toBe('applied');
    expect((await entry(SKILL))?.digest).toBe(sha256('skill 2\n'));
  });

  it("the ownership rule alone refuses a record step whose folder is a link", async () => {
    // the link leads to another place of the kit's own, so no other rule of the walk refuses it first
    const nested = '.izzy-ds/android/izzy-ds-web.yml';
    await onDisk(now, nested);
    await recorded(before, nested);
    const p = await plan(create(nested));
    expect(p.steps).toEqual([record(nested)]);
    linkTo('.izzy-ds/android', '.github/workflows');
    expect(await caught(assertPlanAllowed(f.root, 'update', p.steps, await loadJournal(f.root)))).toMatchObject({ name: 'OwnershipError', rule: 'kit-through-link' });
  });

  // review 1 of #222, finding 2: equal bytes are a record's only evidence, so the place it was planned for is part of the plan
  describe('an agent folder link that leads to another copy of the same bytes', () => {
    const copy = (x: string) => `tools/claude-${x}/skills/izzy-ds/SKILL.md`;
    const redirect = () => {
      rmSync(at('.claude'));
      symlinkSync('tools/claude-b', at('.claude'));
    };
    let undo = () => {};
    beforeEach(async () => {
      undo = selfReadsAsDead();
      for (const x of ['a', 'b']) await onDisk('skill 2\n', copy(x));
      symlinkSync('tools/claude-a', at('.claude'));
      await recorded('skill 1\n', SKILL);
    });
    afterEach(() => undo());
    const settled = async (err: unknown) => {
      expect((err as Error).message).toContain(copy('a'));
      expect((err as Error).message).toContain(copy('b'));
      expect((await entry(SKILL))?.digest).toBe(sha256('skill 1\n'));
      expect((await loadJournal(f.root)).pending).toBeNull();
      expect((await loadJournal(f.root)).entries).toEqual([]);
      for (const x of ['a', 'b']) expect(text(copy(x))).toBe('skill 2\n');
    };

    it('before the apply: stale, naming both places', async () => {
      const p = await plan(create(SKILL, 'skill 2\n'));
      expect(p.steps).toEqual([record(SKILL, 'skill 2\n', 'skill 1\n', copy('a'))]);
      redirect();
      const err = await caught(applyPlan(f.root, applyOpts(f, p)));
      expect(err).toMatchObject({ name: 'PlanError', code: 'stale' });
      await settled(err);
    });

    it('while a command of the apply runs', async () => {
      const p = await plan(create(SKILL, 'skill 2\n'), install);
      let saved = false; // `today` is asked for the journal entry, after the manifest is saved
      const today = () => ((saved = true), TODAY);
      const err = await caught(applyPlan(f.root, applyOpts(f, p, { today, runner: fakeRunner(async () => (redirect(), 0)).runner })));
      expect(err).toBeInstanceOf(ApplyError);
      expect(saved).toBe(false);
      await settled(err);
    });

    it('between the saved manifest and the journal: the manifest goes back', async () => {
      const p = await plan(create(SKILL, 'skill 2\n'));
      let saved: string | undefined;
      // `today` is asked for the journal entry, after the manifest is saved
      const today = () => {
        saved = (JSON.parse(text(MANIFEST_PATH)) as { files: Record<string, { digest: string }> }).files[SKILL]?.digest;
        redirect();
        return TODAY;
      };
      const err = await caught(applyPlan(f.root, applyOpts(f, p, { today })));
      expect(saved).toBe(sha256('skill 2\n'));
      expect(err).toBeInstanceOf(ApplyError);
      await settled(err);
    });

    // review 2 of #222, finding 1: the check that fails here starts a rollback, and the manifest is another's by then
    it('between the saved manifest and the journal, with the manifest replaced too: the replaced one is kept and named, the rest goes back', async () => {
      const other = '.agents/skills/izzy-ds/SKILL.md';
      const merged = '.agents/skills/izzy-ds/playbooks/merged.md';
      await onDisk('skill 1\n', other);
      await recorded('skill 1\n', other);
      const p = await plan(create(SKILL, 'skill 2\n'), create(other, 'skill 2\n'));
      expect(p.steps.map((x) => x.kind)).toEqual(['record', 'create']);
      let replaced = '';
      const today = () => {
        const m = JSON.parse(text(MANIFEST_PATH)) as { files: Record<string, unknown> };
        replaced = `${JSON.stringify({ ...m, files: { ...m.files, [merged]: { digest: sha256('merged\n'), source: null } } }, null, 2)}\n`;
        writeFileSync(at(MANIFEST_PATH), replaced);
        redirect();
        return TODAY;
      };
      const err = await caught(applyPlan(f.root, applyOpts(f, p, { today })));
      expect(err).toBeInstanceOf(ApplyError);
      expect((err as ApplyError).message).toContain(copy('b'));
      expect((err as ApplyError).message).toContain(`${MANIFEST_PATH}: `);
      expect((err as ApplyError).message).toContain('apply --rollback');
      expect((err as ApplyError).restored).toEqual([other]);
      expect(text(MANIFEST_PATH)).toBe(replaced);
      expect(text(other)).toBe('skill 1\n');
      // and --rollback, which finishes it, keeps it as well
      await caught(rollbackPending(f.root, f.env));
      expect(text(MANIFEST_PATH)).toBe(replaced);
      expect((await loadJournal(f.root)).pending).toBeNull();
    });

    // finding 2: the link moves after the last check of the place, while the bytes are read
    it('while the last read of the bytes runs: the place is asked again, and the manifest goes back', async () => {
      const p = await plan(create(SKILL, 'skill 2\n'));
      const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
      const run = async (redirectAt: number) => {
        let reads = 0;
        let err: unknown;
        // counts the opens of the planned copy once the manifest is saved, and moves the link at one of them
        await stopAt(scope, null, async () => (err = await caught(applyPlan(f.root, applyOpts(f, p)))), (op, x) => {
          if (op === 'open' && (x[0] ?? '').endsWith(path.join('claude-a', 'skills', 'izzy-ds', 'SKILL.md')) && text(MANIFEST_PATH).includes(sha256('skill 2\n'))) {
            reads += 1;
            if (reads === redirectAt) redirect();
          }
          return false;
        });
        return { reads, err };
      };
      const manifest = text(MANIFEST_PATH);
      const journal = existsSync(at(JOURNAL_PATH)) ? text(JOURNAL_PATH) : null;
      const { reads, err } = await run(0); // the whole apply, to count them
      expect(err).toMatchObject({ status: 'applied' });
      writeFileSync(at(MANIFEST_PATH), manifest);
      if (journal === null) rmSync(at(JOURNAL_PATH));
      else writeFileSync(at(JOURNAL_PATH), journal);
      const q = await plan(create(SKILL, 'skill 2\n'));
      expect(q.digest).toBe(p.digest);
      const last = await run(reads);
      expect(last.err).toBeInstanceOf(ApplyError);
      await settled(last.err);
    });

    it("the bytes are read in the plan's place, whatever the link leads to by then", async () => {
      const p = await plan(create(SKILL, 'skill 2\n'));
      await onDisk('the team\'s\n', copy('a'));
      redirect(); // leads to the very bytes the plan records, in another place
      expect(await digestInPlace(f.root, p.steps[0] as RecordStep)).toBe(sha256("the team's\n"));
    });

    // finding 4: a pending command could write through the moved link before the commit's check
    it('while the apply is stopped before its command: the resume runs nothing, and names both places and the rollback', async () => {
      const p = await plan(create(SKILL, 'skill 2\n'), install);
      let stopped = false;
      const never = fakeRunner(async () => ((stopped = true), new Promise<number>(() => undefined)));
      const running = applyPlan(f.root, applyOpts(f, p, { runner: never.runner }));
      void running.catch(() => undefined);
      await vi.waitFor(() => expect(stopped).toBe(true), { timeout: 20_000 });
      redirect();
      const again = fakeRunner();
      const err = await caught(applyPlan(f.root, applyOpts(f, p, { runner: again.runner })));
      expect(again.calls).toEqual([]);
      expect(err).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining('apply --rollback') });
      expect((err as Error).message).toContain(copy('a'));
      expect((err as Error).message).toContain(copy('b'));
      await rollbackPending(f.root, f.env);
      await settled(err);
    });

    it.each([MANIFEST_PATH, JOURNAL_PATH])('while the apply is stopped right before it writes %s, then resumed', async (rel) => {
      const p = await plan(create(SKILL, 'skill 2\n'));
      const temp = tempNameFor(p.digest, 'file', rel);
      const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
      const recordedNow = () => text(MANIFEST_PATH).includes(sha256('skill 2\n'));
      const stop = await stopAt(scope, { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), (op, a) => op === 'open' && (a[0] ?? '').endsWith(temp) && (rel === MANIFEST_PATH || recordedNow()));
      expect(stop.stopped).toBe(true);
      expect(recordedNow()).toBe(rel === JOURNAL_PATH);
      redirect();
      const err = await caught(applyPlan(f.root, applyOpts(f, p)));
      expect(err).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining('apply --rollback') });
      await rollbackPending(f.root, f.env);
      await settled(err);
    });
  });
});

describe('finding 3: the name on disk is the recorded one', () => {
  const caseInsensitive = (() => {
    const d = tempDir('izzy-ds-case-');
    writeFileSync(path.join(d, 'a'), '');
    return existsSync(path.join(d, 'A'));
  })();
  const spelled = '.claude/skills/izzy-ds/skill.md';
  beforeEach(async () => {
    await onDisk('skill 2\n', SKILL);
    await recorded('skill 1\n', SKILL);
  });

  it.runIf(oneName(caseInsensitive))('a file renamed in letter case is a conflict that names the spelling on disk', async () => {
    renameSync(at(SKILL), at(spelled));
    const p = await plan(create(SKILL, 'skill 2\n'));
    expect(p.steps).toEqual([]);
    expect(p.conflicts).toEqual([{ path: SKILL, reason: expect.stringContaining(`spelled ${spelled} on disk`) }]);
  });

  it.runIf(oneName(caseInsensitive))('renamed after planning, it is refused at apply and not recorded', async () => {
    const p = await plan(create(SKILL, 'skill 2\n'));
    renameSync(at(SKILL), at(spelled));
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(spelled) });
    expect((await entry(SKILL))?.digest).toBe(sha256('skill 1\n'));
  });
});

describe('finding 4: a refresh alone brings no run step', () => {
  const fetchTools: ApplyStep = { kind: 'run', command: ['izzy-ds', 'tools', 'fetch', 'android'], description: 'fetch' };
  const refresh = (runsNeedFileSteps: NonNullable<Parameters<typeof draft>[2]>['runsNeedFileSteps'], ...more: ApplyStep[]) =>
    planned(f, draft('update', [create(), ...more, fetchTools], { runsNeedFileSteps }));
  beforeEach(async () => {
    await onDisk(now);
    await recorded(before);
  });

  it('the run steps that go with file steps are left out, and the apply runs no command', async () => {
    for (const need of [true, (s: ApplyStep) => s === fetchTools]) expect((await refresh(need)).steps).toEqual([record()]);
    const p = await refresh(true);
    const offline = fakeRunner(async () => 1); // a fetch would fail
    expect((await applyPlan(f.root, applyOpts(f, p, { runner: offline.runner }))).status).toBe('applied');
    expect(offline.calls).toEqual([]);
    expect((await entry())?.digest).toBe(sha256(now));
  });

  it('beside a real file change they stay', async () => {
    const p = await refresh(true, create(SKILL, 'skill 1\n'));
    expect(p.steps).toEqual([record(), create(SKILL, 'skill 1\n'), fetchTools]);
  });

  it('a hook that the file would install is not listed: nothing is installed', async () => {
    const hook = { agent: 'claude-code', owner: 'izzy-ds', file: WORKFLOW, event: 'Stop', matcher: null, command: 'x', timeout: 1 } as const;
    const p = await planned(f, draft('update', [create()], { hooks: [{ ...hook, installedBy: WORKFLOW }] }));
    expect(p.hooks).toEqual([]);
  });
});

// The sweep of the kill-sweep suite for a plan with nothing but a record step: stopped before and after every disk call.
// Skipped on Windows, as that suite is (a run stopped right after `open` keeps its file open); the stops between the two
// saves run there. IZZY_KILL_SWEEP=1 stops at every point, by default at every 9th, as there.
const STRIDE = process.env.IZZY_KILL_SWEEP === '1' ? 1 : 9;
describe('a killed apply', () => {
  let undo: () => void;
  beforeEach(() => {
    undo = selfReadsAsDead();
  });
  afterEach(() => undo());
  const setUp = async () => {
    await onDisk(now);
    await recorded(before);
    return plan(create());
  };
  const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
  // the way out an interrupted begin names: --rollback, then the apply again
  const applyAgain = async (p: Plan) => {
    const first = await caught(applyPlan(f.root, applyOpts(f, p)));
    if (!(first instanceof Error)) return;
    expect(first.message).toContain('apply --rollback');
    await rollbackPending(f.root, f.env);
    await applyPlan(f.root, applyOpts(f, p));
  };
  const settled = async (was: ReturnType<typeof file>, want: 'new' | 'old' | 'either', where: string) => {
    const j = await loadJournal(f.root);
    expect(j.pending, where).toBeNull();
    const applied = j.entries.length === 1;
    if (want !== 'either') expect(applied, where).toBe(want === 'new');
    // the journal and the manifest say the same: never a recorded digest without its apply, or the reverse
    expect(await entry(), where).toEqual(applied ? { digest: sha256(now), source: SOURCE } : { digest: sha256(before), source: null });
    expect(file(), where).toEqual(was);
    expect(existsSync(at('.izzy-ds/staging')), where).toBe(false);
  };

  it.each(['resumed', 'rolled back'] as const)('between the saved record and the journal, %s', async (how) => {
    const p = await setUp();
    const was = file();
    const journalTemp = tempNameFor(p.digest, 'file', JOURNAL_PATH);
    const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), (op, a) => op === 'open' && (a[0] ?? '').endsWith(journalTemp) && text(MANIFEST_PATH).includes(sha256(now)));
    expect(stop.stopped).toBe(true);
    expect((await entry())?.digest).toBe(sha256(now));
    if (how === 'resumed') await applyPlan(f.root, applyOpts(f, p));
    else await rollbackPending(f.root, f.env);
    await settled(was, how === 'resumed' ? 'new' : 'old', how);
  });

  it.skipIf(process.platform === 'win32').each(['resumed', 'rolled back'] as const)('at any disk call, %s: the manifest and the journal agree, and the file is untouched', { timeout: 600_000 }, async (how) => {
    const { ops } = await stopAt(scope(), null, async () => applyPlan(f.root, applyOpts(f, await setUp())));
    expect(ops).toBeGreaterThan(10);
    let stops = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [false, true]) {
        if ((2 * n + (after ? 1 : 0)) % STRIDE !== 0) continue;
        await dropFixture(f);
        f = await makeFixture();
        const p = await setUp();
        const was = file();
        const { stopped } = await stopAt(scope(), { n, after }, () => applyPlan(f.root, applyOpts(f, p)));
        if (!stopped) continue;
        stops += 1;
        if (how === 'resumed') await applyAgain(p);
        else await rollbackPending(f.root, f.env);
        await settled(was, how === 'resumed' ? 'new' : 'either', `${after ? 'after' : 'before'} call ${n}`);
      }
    }
    expect(stops).toBeGreaterThan(10);
  });
});

describe('its neighbours stay as they were', () => {
  it('a file recorded at the output is dropped', async () => {
    await onDisk(now);
    await recorded(now);
    expect(nothing(await plan(create()))).toEqual(NOTHING);
  });

  it('a file that is neither the record nor the output is modified locally', async () => {
    await onDisk(`${before}# a line of the team's\n`);
    await recorded(before);
    expect(nothing(await plan(create()))).toEqual({ ...NOTHING, conflicts: [{ path: WORKFLOW, reason: 'modified locally' }] });
  });

  // What the planner does today, held so that a change of it is seen (not a wish): the step is dropped and no entry is made
  it('a file with NO entry that holds the output is dropped, and a later output is "exists and differs"', async () => {
    await onDisk(now);
    expect(nothing(await plan(create()))).toEqual(NOTHING);
    expect(await entry()).toBeUndefined();
    expect(nothing(await plan(create(WORKFLOW, before)))).toEqual({ ...NOTHING, conflicts: [{ path: WORKFLOW, reason: 'exists and differs; not overwritten' }] });
  });

  it("a project's file that holds the output gets no record", async () => {
    await onDisk('team\n', 'docs/team.md');
    const p = await planned(f, draft('init', [{ kind: 'create', path: 'docs/team.md', contents: 'team\n', owner: 'project' }]));
    expect(nothing(p)).toEqual(NOTHING);
  });

  it.each([
    ["sync's mirror", '.izzy-ds/home/DESIGN.md'],
    ["a consumer's copy", 'DESIGN.md'],
  ])('%s that holds the output gets no record, with a manifest entry or without', async (_name, p) => {
    const consumer = { version: 1, prefix: 'fx', role: 'consumer', home: { url: 'https://example.com/home.git', ref: 'v1', commit: 'a'.repeat(40), digest: sha256('home (test input)') }, a11yLevel: 'AA', locales: ['en'], sourceLocale: 'en', core: { level: 'strict' } }; // test input
    await writeRepoFile(f.root, '.izzy-ds/config.json', JSON.stringify(consumer, null, 2) + '\n');
    await onDisk('# Design (test input)\n', p);
    const step: ApplyStep = { kind: 'create', path: p, contents: '# Design (test input)\n', owner: 'generated' };
    expect(nothing(await planned(f, draft('sync', [step])))).toEqual(NOTHING);
    await recorded('an older text (test input)\n', p);
    expect(nothing(await planned(f, draft('sync', [step])))).toEqual(NOTHING);
  });
});
