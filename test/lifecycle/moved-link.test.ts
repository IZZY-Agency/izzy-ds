// Issue #224: a plan made through a linked folder (`.claude -> tools/copy-a`) is made for the file in that folder. When the
// link is moved to another folder whose copy holds the same bytes, every other check passes, so each file step carries the
// place its path led to (`real`), and apply refuses once the path leads elsewhere. Every sequence here runs for each kind of
// file step and at each point the link can be moved. Repos, files and dates are test inputs.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { CODEOWNERS_MARKER } from '../../src/lifecycle/codeowners.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath } from '../../src/lifecycle/plan/paths.js';
import { planDigest, planShapeProblem, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { hookConfigStep } from '../../src/lifecycle/wire/hooks.js';
import { writeRepoFile } from '../support/repo.js';
import { TODAY, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { rollsBackByTheRule } from './helpers/rollback-rule.js';

const SKILL = '.claude/skills/izzy-ds/SKILL.md';
const OLD = 'skill 1\n';
const NEW = 'skill 2\n';
const TEAM_SETTINGS = '{\n  "model": "opus"\n}\n';
const HOOK = hookConfigStep('claude-code', TEAM_SETTINGS) as Extract<ApplyStep, { kind: 'integrate' }>; // what the kit plans over it
const TEAM_OWNERS = '* @octo-org/web\n';
const OTHER = "the team's own text\n"; // what the other copy holds when it holds neither text of the plan
const BLOCK = '/tokens/ @octo-org/design-system';

let f: Fixture;
let undo = () => {};
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
});
afterEach(async () => {
  undo();
  await releaseStops();
  await dropFixture(f);
});

const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
/** `link` leads to `target` (repo-relative). A junction on Windows: it needs no privilege, and its target is absolute. */
const linkTo = (target: string, link = '.claude') => {
  if (lstatSync(at(link), { throwIfNoEntry: false }) !== undefined) unlinkSync(at(link));
  if (process.platform === 'win32') symlinkSync(at(target), at(link), 'junction');
  else symlinkSync(path.relative(path.dirname(at(link)), at(target)), at(link));
};
const caught = (p: Promise<unknown>): Promise<unknown> => p.then((r) => r, (e: unknown) => e);
const recorded = async (contents: string) => {
  const m = await loadManifest(f.root);
  await saveManifest(f.root, { ...m, files: { ...m.files, [SKILL]: { digest: sha256(contents), source: null } } });
};

interface Case {
  name: string;
  link: string;
  file: string; // below the linked folder
  before: string | null; // what both copies hold when the plan is made
  after: string | null; // what the step leaves
  step: ApplyStep;
}
const CASES: Case[] = [
  { name: 'a create of a missing file', link: '.claude', file: 'skills/izzy-ds/SKILL.md', before: null, after: NEW, step: { kind: 'create', path: SKILL, contents: NEW, owner: 'kit' } },
  { name: 'a create that overwrites', link: '.claude', file: 'skills/izzy-ds/SKILL.md', before: OLD, after: NEW, step: { kind: 'create', path: SKILL, contents: NEW, owner: 'kit' } },
  { name: 'a delete', link: '.claude', file: 'skills/izzy-ds/SKILL.md', before: OLD, after: null, step: { kind: 'delete', path: SKILL, digest: sha256(OLD), description: 'delete' } },
  { name: 'an integrate', link: '.claude', file: 'settings.json', before: TEAM_SETTINGS, after: HOOK.after, step: HOOK },
  {
    name: 'a managed block',
    link: 'docs',
    file: 'CODEOWNERS',
    before: TEAM_OWNERS,
    after: upsertBlock(TEAM_OWNERS, 'docs/CODEOWNERS', CODEOWNERS_MARKER, BLOCK),
    step: { kind: 'managed-block', path: 'docs/CODEOWNERS', marker: CODEOWNERS_MARKER, block: BLOCK },
  },
];

describe.each(CASES)('$name through a link that is moved', ({ link, file, before, after, step }) => {
  const target = (step as { path: string }).path;
  const a = `tools/copy-a/${file}`;
  const b = `tools/copy-b/${file}`;
  let p: Plan;
  const move = () => linkTo('tools/copy-b', link);
  const moveBack = () => linkTo('tools/copy-a', link);
  beforeEach(async () => {
    for (const x of ['a', 'b']) {
      mkdirSync(at(`tools/copy-${x}`), { recursive: true });
      if (before !== null) await writeRepoFile(f.root, `tools/copy-${x}/${file}`, before);
    }
    moveBack();
    if (before === OLD) await recorded(OLD);
    p = await planned(f, draft('update', [step]));
    expect(p.conflicts).toEqual([]);
    expect(p.steps).toHaveLength(1);
  });

  const namesBoth = (e: unknown) => {
    const { message } = e as Error;
    expect(message).toContain(a);
    expect(message).toContain(b);
  };
  const scope = () => [f.root, realpathSync.native(f.root)];
  // the one call that changes the file: the write's rename into place, or the delete's unlink
  const change = (op: string, args: readonly string[]) => {
    const names = args.map((x) => x.split(/[\\/]/).at(-1));
    return after === null ? op === 'unlink' && names[0] === path.basename(file) && !args[0]!.includes('staging') : op === 'rename' && names[0] === tempNameFor(p.digest, 'file', target);
  };
  const rolledBack = (plan: Plan = p, run: () => Promise<unknown> = () => rollbackPending(f.root, f.env)) =>
    rollsBackByTheRule(f, plan, [{ path: target, place: a, begin: before }], run, before === null ? ['tools/copy-a/skills', 'tools/copy-a/skills/izzy-ds'] : []);
  const stopped = async (when: { after: boolean }) => {
    const r = await stopAt(scope(), { n: 1, after: when.after }, () => applyPlan(f.root, applyOpts(f, p)), change);
    expect(r.stopped).toBe(true);
    expect(read(a)).toBe(when.after ? after : before);
  };

  it('the plan names the place, and applies there', async () => {
    expect(p.steps[0]).toMatchObject({ path: target, real: a });
    await applyPlan(f.root, applyOpts(f, p));
    expect(read(a)).toBe(after);
    expect(read(b)).toBe(before);
  });

  it('before the apply: stale, naming both places, and neither copy changes', async () => {
    move();
    const e = await caught(applyPlan(f.root, applyOpts(f, p)));
    expect(e).toMatchObject({ name: 'PlanError', code: 'stale' });
    namesBoth(e);
    expect([read(a), read(b)]).toEqual([before, before]);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('before the apply, to a copy that holds the new text already: stale', async () => {
    if (after === null) rmSync(at(b));
    else await writeRepoFile(f.root, b, after);
    move();
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ code: 'stale' });
    expect([read(a), read(b)]).toEqual([before, after]);
  });

  it("while an apply is stopped before its write: the resume is stale, and a rollback changes nothing in either copy but the apply's own temporary file at the place the plan was made for", async () => {
    await stopped({ after: false });
    move();
    const e = await caught(applyPlan(f.root, applyOpts(f, p)));
    expect(e).toMatchObject({ name: 'PlanError', code: 'stale' });
    namesBoth(e);
    expect([read(a), read(b)]).toEqual([before, before]);
    const { said, kept } = await rolledBack();
    expect(kept).toEqual([target]);
    namesBoth(said);
    expect([read(a), read(b)]).toEqual([before, before]);
  });

  it('after the write of a stopped apply: the resume is stale, and the rollback finishes, keeps the path and names both places', async () => {
    await stopped({ after: true });
    move();
    const e = await caught(applyPlan(f.root, applyOpts(f, p)));
    expect(e).toMatchObject({ name: 'PlanError', code: 'stale' });
    namesBoth(e);
    expect([read(a), read(b)]).toEqual([after, before]);
    const { said, kept } = await rolledBack();
    expect(kept).toEqual([target]);
    namesBoth(said);
    expect((said as Error).message).toContain('the rollback finished');
    expect([read(a), read(b)]).toEqual([after, before]);
  });

  describe.each([
    ['as planned', before],
    ['other bytes', OTHER],
  ])('after the write of a stopped apply, the other copy holding %s', (_, there) => {
    beforeEach(async () => {
      await stopped({ after: true });
      if (there !== before) await writeRepoFile(f.root, b, there!);
      move();
    });

    it('the link pointed back before the rollback: it restores the first place', async () => {
      moveBack();
      const { said, kept } = await rolledBack();
      expect([said, kept]).toEqual([[target], []]);
      expect([read(a), read(b)]).toEqual([before, there]);
    });

    it('the rollback keeps the path; the first place put right as it says, there is nothing more to do', async () => {
      expect((await rolledBack()).kept).toEqual([target]);
      expect([read(a), read(b)]).toEqual([after, there]);
      if (before === null) rmSync(at(a));
      else {
        mkdirSync(path.dirname(at(a)), { recursive: true });
        copyFileSync(at(backupPath(p.digest, target)), at(a));
      }
      expect(await caught(rollbackPending(f.root, f.env))).toEqual([]);
      expect([read(a), read(b)]).toEqual([before, there]);
    });
  });

  it('the rollback of a failed apply left unfinished: the next apply finishes it, and says the same', async () => {
    await caught(applyPlan(f.root, applyOpts(f, p, { today: () => (move(), TODAY) })));
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    const { said, kept } = await rolledBack(p, () => applyPlan(f.root, applyOpts(f, p)));
    expect(kept).toEqual([target]);
    namesBoth(said);
    expect([read(a), read(b)]).toEqual([after, before]);
  });

  it('after the write of a stopped apply, the first place changed by the team since: the rollback leaves it, says so and finishes', async () => {
    await stopped({ after: true });
    await writeRepoFile(f.root, a, 'the team changed it\n');
    move();
    namesBoth((await rolledBack()).said);
    expect([read(a), read(b)]).toEqual(['the team changed it\n', before]);
  });

  it('between the write and the journal: the apply fails, naming both places, and never touches the other copy', async () => {
    const today = () => (move(), TODAY); // asked for the journal entry, after every write
    const e = await caught(applyPlan(f.root, applyOpts(f, p, { today })));
    expect(e).toBeInstanceOf(ApplyError);
    namesBoth(e);
    expect(read(b)).toBe(before);
    expect((await loadJournal(f.root)).entries).toEqual([]);
    // the link put back, --rollback finishes it
    moveBack();
    await caught(rollbackPending(f.root, f.env));
    expect([read(a), read(b)]).toEqual([before, before]);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it.each([
    ['as planned', before],
    ['other bytes', OTHER],
  ])('while a command of the apply runs, before the write, the other copy holding %s: neither copy changes, and --rollback finishes', async (_, there) => {
    if (there !== before) await writeRepoFile(f.root, b, there!);
    const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
    const q = await planned(f, draft('update', [install, step], { packageManager: 'npm' }));
    const e = await caught(applyPlan(f.root, applyOpts(f, q, { runner: fakeRunner(() => (move(), 0)).runner })));
    expect(e).toBeInstanceOf(ApplyError);
    namesBoth(e);
    expect([read(a), read(b)]).toEqual([before, there]);
    expect((await rolledBack(q)).kept).toEqual([target]);
    expect([read(a), read(b)]).toEqual([before, there]);
  });

  it('the first folder itself made a link to the other: stale, before the apply and while it runs', async () => {
    const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
    const relink = () => {
      renameSync(at('tools/copy-a'), at('tools/copy-c'));
      linkTo('tools/copy-b', 'tools/copy-a');
    };
    const c = `tools/copy-c/${file}`;
    const q = await planned(f, draft('update', [install, step], { packageManager: 'npm' }));
    const e = await caught(applyPlan(f.root, applyOpts(f, q, { runner: fakeRunner(() => (relink(), 0)).runner })));
    expect(e).toBeInstanceOf(ApplyError);
    namesBoth(e);
    expect([read(c), read(b)]).toEqual([before, before]);
    await caught(rollbackPending(f.root, f.env));
    await planned(f, draft('update', [step])); // the place is the other copy's now, by a chain of links
    unlinkSync(at('tools/copy-a'));
    renameSync(at('tools/copy-c'), at('tools/copy-a'));
    const r = await planned(f, draft('update', [step]));
    relink();
    const before2 = await caught(applyPlan(f.root, applyOpts(f, r)));
    expect(before2).toMatchObject({ name: 'PlanError', code: 'stale' });
    namesBoth(before2);
    expect([read(c), read(b)]).toEqual([before, before]);
  });

  it('while a command of the apply runs, after the write: refused before the manifest is saved', async () => {
    const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
    const q = await planned(f, draft('update', [step, install], { packageManager: 'npm' }));
    let saved = false; // `today` is asked for the journal entry, after the manifest is saved
    const today = () => ((saved = true), TODAY);
    const e = await caught(applyPlan(f.root, applyOpts(f, q, { today, runner: fakeRunner(() => (move(), 0)).runner })));
    expect(e).toBeInstanceOf(ApplyError);
    namesBoth(e);
    expect(saved).toBe(false);
    expect(read(b)).toBe(before);
  });

  it('after the write of a stopped apply, with the first folder renamed: the rollback says its file was left, and finishes', async () => {
    await stopped({ after: true });
    renameSync(at('tools/copy-a'), at('tools/copy-c'));
    move();
    const { said, kept } = await rolledBack();
    expect(kept).toEqual([target]);
    namesBoth(said);
    expect([read(`tools/copy-c/${file}`), read(b)]).toEqual([after, before]);
  });

  it('before the step of a stopped apply began, with the first folder renamed: the path is kept, and neither folder changes', async () => {
    // right after the transaction began: the checkpoint names a step before its write, so a later stop can't show it never wrote
    const r = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p)), (op, args) => op === 'rename' && args.at(-1)!.endsWith(path.basename(JOURNAL_PATH)));
    expect(r.stopped).toBe(true);
    renameSync(at('tools/copy-a'), at('tools/copy-c'));
    move();
    expect((await rolledBack()).kept).toEqual([target]);
    expect([read(`tools/copy-c/${file}`), read(b)]).toEqual([before, before]);
  });

  // the hook of stopAt sees every disk call: here it only moves the link at one of them, and stops nothing
  const applyMoving = async (when: (op: string, args: readonly string[]) => boolean) => {
    let result: unknown;
    let moves = 0;
    await stopAt([...scope(), f.home, realpathSync.native(f.home)], null, async () => (result = await caught(applyPlan(f.root, applyOpts(f, p)))), (op, args) => {
      if (moves === 0 && when(op, args)) {
        moves++;
        move();
      }
      return false;
    });
    expect(moves).toBe(1);
    expect(result).toBeInstanceOf(ApplyError);
    namesBoth(result);
  };

  it('between the last read and the write: nothing is written', async () => {
    await applyMoving((op, args) => op === 'rename' && args.at(-1)!.endsWith('progress.json')); // the step's own checkpoint
    expect([read(a), read(b)]).toEqual([before, before]);
    expect((await rolledBack()).kept).toEqual([target]);
  });

  it('after the last check, while the write runs: the other copy is never the one changed', async () => {
    mkdirSync(path.dirname(at(b)), { recursive: true });
    const entries = () => readdirSync(at('tools/copy-b'), { recursive: true }).sort();
    const there = entries();
    const made = path.dirname(at(a));
    // a create makes its folders first and records each; every other step is caught at its own disk call
    if (before === null) await applyMoving((op, args) => op === 'rename' && existsSync(made) && args.at(-1)!.includes('pending'));
    else await applyMoving(change);
    expect(read(b)).toBe(before);
    expect(entries()).toEqual(there);
  });

  it('the link replaced by a folder with the same bytes: stale', async () => {
    unlinkSync(at(link));
    mkdirSync(at(link));
    if (before !== null) await writeRepoFile(f.root, target, before);
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ code: 'stale' });
    expect([read(a), read(target)]).toEqual([before, before]);
  });

  it('a plan file from before the field: stale while a link is on the path', async () => {
    const { digest: _, ...rest } = p;
    const steps = rest.steps.map((s) => {
      const { real: _real, ...old } = s as ApplyStep & { real?: string };
      return old as ApplyStep;
    });
    const old: Plan = { ...rest, steps, digest: planDigest({ ...rest, steps }) };
    await recordPlan(f.root, old, f.env);
    await writePlan(f.root, old);
    const e = await caught(applyPlan(f.root, applyOpts(f, old)));
    expect(e).toMatchObject({ code: 'stale' });
    expect((e as Error).message).toContain(a);
    expect([read(a), read(b)]).toEqual([before, before]);
  });
});

describe('the place a plan holds', () => {
  const create = (p: string): ApplyStep => ({ kind: 'create', path: p, contents: NEW, owner: 'kit' });

  it('a path with no link has none, and its step is what it was', async () => {
    const p = await planned(f, draft('update', [create(SKILL)]));
    expect(p.steps).toEqual([create(SKILL)]);
    expect(readFileSync(at('.izzy-ds/plan.json'), 'utf8')).not.toContain('"real"');
  });

  it('a link to a link: the folder at the end of the chain', async () => {
    mkdirSync(at('tools/claude'), { recursive: true });
    linkTo('tools/claude', 'tools/current');
    linkTo('tools/current');
    const p = await planned(f, draft('update', [create(SKILL)]));
    expect(p.steps[0]).toMatchObject({ real: 'tools/claude/skills/izzy-ds/SKILL.md' });
  });

  it('a link below the agent folder: a conflict, as before', async () => {
    mkdirSync(at('tools/skills'), { recursive: true });
    mkdirSync(at('.claude'));
    linkTo('tools/skills', '.claude/skills');
    const p = await planned(f, draft('update', [create(SKILL)]));
    expect(p.steps).toEqual([]);
    expect(p.conflicts.map((c) => c.path)).toEqual([SKILL]);
  });

  it('a hand-edited one is a changed plan, and one that is no repo path is refused', async () => {
    mkdirSync(at('tools/claude'), { recursive: true });
    linkTo('tools/claude');
    const p = await planned(f, draft('update', [create(SKILL)]));
    const edited = (real: string): Plan => ({ ...p, steps: [{ ...p.steps[0]!, real } as ApplyStep] });
    await writeRepoFile(f.root, '.izzy-ds/plan.json', JSON.stringify(edited('tools/other/skills/izzy-ds/SKILL.md')));
    expect(await caught(applyPlan(f.root, applyOpts(f, p)))).toMatchObject({ code: 'tampered' });
    expect(planShapeProblem(edited('../outside/SKILL.md'))).toContain('steps.0.real: ');
  });

  it('a link moved between planning and writing the plan: the plan is not written', async () => {
    for (const x of ['a', 'b']) mkdirSync(at(`tools/copy-${x}`), { recursive: true });
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [create(SKILL)]));
    linkTo('tools/copy-b');
    expect(await caught(writePlan(f.root, p, f.env))).toMatchObject({ code: 'stale' });
  });
});
