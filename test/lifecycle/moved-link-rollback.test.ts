// Issue #224, review 1: what a rollback, `--rollback --adopt` and the folders of a create do once a linked folder leads
// elsewhere. In every sequence the folder the link leads to now (`tools/copy-b`) is somebody else's: it is byte for byte what
// it was. Repos, files and dates are test inputs.
import { copyFileSync, existsSync, lstatSync, mkdirSync, promises, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, adoptPending, applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { rollsBackByTheRule, type PlannedPath } from './helpers/rollback-rule.js';

const SKILL = '.claude/skills/izzy-ds/SKILL.md';
const FILE = 'skills/izzy-ds/SKILL.md';
const A = `tools/copy-a/${FILE}`;
const B = `tools/copy-b/${FILE}`;
const OLD = 'skill 1\n';
const NEW = 'skill 2\n';
const TEAM = "the team's own skill\n";
const CREATE: ApplyStep = { kind: 'create', path: SKILL, contents: NEW, owner: 'kit' };
const DELETE: ApplyStep = { kind: 'delete', path: SKILL, digest: sha256(OLD), description: 'delete' };
const INSTALL: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };

let f: Fixture;
let undo = () => {};
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
  for (const x of ['a', 'b']) mkdirSync(at(`tools/copy-${x}`), { recursive: true });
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
/** Every entry below `rel`, with each file's text. */
const tree = (rel: string): Record<string, string | null> =>
  Object.fromEntries(
    readdirSync(at(rel), { withFileTypes: true }).flatMap((e): [string, string | null][] =>
      e.isDirectory() ? [[`${rel}/${e.name}`, null], ...Object.entries(tree(`${rel}/${e.name}`))] : [[`${rel}/${e.name}`, readFileSync(at(`${rel}/${e.name}`), 'utf8')]],
    ),
  );
const scope = () => [f.root, realpathSync.native(f.root)];
const everywhere = () => [...scope(), f.home, realpathSync.native(f.home)];
const pending = async () => (await loadJournal(f.root)).pending;
const messageOf = (e: unknown) => (e as Error).message;
const namesBoth = (e: unknown) => {
  expect(messageOf(e)).toContain(A);
  expect(messageOf(e)).toContain(B);
};
const recorded = async () => {
  const m = await loadManifest(f.root);
  await saveManifest(f.root, { ...m, files: { ...m.files, [SKILL]: { digest: sha256(OLD), source: null } } });
};
const inFolder = (p: string, rel: string) => p.replaceAll('\\', '/').endsWith(`/${rel}`);
/** The write's rename into place, or the delete's unlink of the file itself. */
const changes = (p: Plan) => (op: string, args: readonly string[]) =>
  op === 'rename' ? path.basename(args[0]!) === tempNameFor(p.digest, 'file', SKILL) : op === 'unlink' && inFolder(args[0]!, FILE) && !args[0]!.includes('staging');
const stopped = async (p: Plan, after = true) => {
  expect((await stopAt(scope(), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, p)), changes(p))).stopped).toBe(true);
};
/** The rollback of `p`, whose path led to copy-a, by the rule's three checks (helpers/rollback-rule.ts). */
const rolledBack = (p: Plan, begin: string | null, over: { run?: () => Promise<unknown>; of?: Partial<PlannedPath>; made?: string[] } = {}) =>
  rollsBackByTheRule(f, p, [{ path: SKILL, place: A, begin, ...over.of }], over.run ?? (() => rollbackPending(f.root, f.env)), over.made ?? (begin === null ? ['tools/copy-a/skills', 'tools/copy-a/skills/izzy-ds'] : []));
/** `run`, with the link moved once, right before the first disk-changing call `when` picks. */
const movingAt = async (when: (op: string, args: readonly string[]) => boolean, move: () => void, run: () => Promise<unknown>) => {
  let result: unknown;
  let moves = 0;
  await stopAt(everywhere(), null, async () => (result = await caught(run())), (op, args) => {
    if (moves === 0 && when(op, args)) {
      moves++;
      move();
    }
    return false;
  });
  expect(moves).toBe(1);
  return result;
};
/** `run`, with `seen` told of every call of node:fs/promises' `op`, before it is made. */
const watching = async (op: 'lstat' | 'realpath', seen: (p: string) => void, run: () => Promise<unknown>) => {
  const real = promises[op] as (...args: unknown[]) => Promise<unknown>;
  (promises as unknown as Record<string, unknown>)[op] = (...args: unknown[]) => {
    seen(String(args[0]));
    return real(...args);
  };
  syncBuiltinESMExports();
  try {
    return await caught(run());
  } finally {
    (promises as unknown as Record<string, unknown>)[op] = real;
    syncBuiltinESMExports();
  }
};

describe.each([
  ['the new text', NEW],
  ["a team's text", TEAM],
])('a chain of links moved in the middle, to a folder that holds %s', (_, text) => {
  let before: Record<string, string | null>;
  const move = () => linkTo('tools/copy-b', 'tools/current');
  beforeEach(async () => {
    linkTo('tools/copy-a', 'tools/current');
    linkTo('tools/current');
    await writeRepoFile(f.root, B, text);
    before = tree('tools/copy-b');
  });

  it('after the write of a stopped apply: kept and listed; the first place put right as it says, there is nothing more to do', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    move();
    const { said, kept } = await rolledBack(p, null);
    expect(kept).toEqual([SKILL]);
    namesBoth(said);
    expect(read(A)).toBe(NEW);
    unlinkSync(at(A));
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([]);
    expect(tree('tools/copy-b')).toEqual(before);
  });

  it('between the checkpoint and the write of a stopped apply: kept and listed', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, false);
    move();
    const { said, kept } = await rolledBack(p, null);
    expect(kept).toEqual([SKILL]);
    namesBoth(said);
  });

  it('while a command runs, before the write: the apply fails, and --rollback keeps the path', async () => {
    const p = await planned(f, draft('update', [INSTALL, CREATE], { packageManager: 'npm' }));
    const e = await caught(applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(() => (move(), 0)).runner })));
    expect(e).toBeInstanceOf(ApplyError);
    expect(tree('tools/copy-b')).toEqual(before);
    namesBoth(e);
    expect(read(A)).toBeNull();
    expect((await rolledBack(p, null)).kept).toEqual([SKILL]);
  });

  it("while the rollback reads the first place's file: that file is the one deleted", async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    const run = () => movingAt((op, args) => op === 'open' && inFolder(args[0]!, A), move, () => rollbackPending(f.root, f.env));
    const { said, kept } = await rolledBack(p, null, { run });
    expect([said, kept, read(A)]).toEqual([[SKILL], [], null]);
  });
});

it("the first place's file made a folder, and the chain moved to a folder that holds the new text: listed, and nothing deleted", async () => {
  linkTo('tools/copy-a', 'tools/current');
  linkTo('tools/current');
  await writeRepoFile(f.root, B, NEW);
  const p = await planned(f, draft('update', [CREATE]));
  await stopped(p);
  unlinkSync(at(A));
  mkdirSync(at(A));
  linkTo('tools/copy-b', 'tools/current');
  const { said, kept } = await rolledBack(p, null);
  expect(kept).toEqual([SKILL]);
  namesBoth(said);
  expect(lstatSync(at(A)).isDirectory()).toBe(true);
});

describe('the link moved while a rollback puts a file back', () => {
  // the rollback's last look at the file itself, or its own change of it
  const POINTS = ['after its last check', 'at the change itself'] as const;
  const CASES = [
    { name: 'the file the apply created is deleted', before: null, step: CREATE },
    { name: 'the old text is written back', before: OLD, step: CREATE },
    { name: 'the deleted file is made again', before: OLD, step: DELETE },
  ];
  it.each(CASES.flatMap((c) => POINTS.map((point) => ({ ...c, point }))))('$point, $name: in the first folder', async ({ before, step, point }) => {
    for (const x of [A, B]) if (before !== null) await writeRepoFile(f.root, x, before);
    linkTo('tools/copy-a');
    if (before !== null) await recorded();
    const p = await planned(f, draft('update', [step]));
    await stopped(p);
    await writeRepoFile(f.root, B, TEAM);
    const move = () => linkTo('tools/copy-b');
    const run = async () => {
      if (point === 'at the change itself') return movingAt(changes(p), move, () => rollbackPending(f.root, f.env));
      // a missing file is looked for once more before that, by the read of it
      const last = step === DELETE ? 2 : 1;
      let looks = 0;
      const said = await watching('lstat', (x) => {
        if (x.includes('staging') || !(inFolder(x, SKILL) || inFolder(x, A))) return;
        if (++looks === last) move();
      }, () => rollbackPending(f.root, f.env));
      expect(looks).toBeGreaterThanOrEqual(last);
      return said;
    };
    expect(await rolledBack(p, before, { run })).toEqual({ said: [SKILL], kept: [] });
  });
});

describe('the link moved right before the rollback reads the file, to a folder that holds the old text', () => {
  const start = async () => {
    for (const x of [A, B]) await writeRepoFile(f.root, x, OLD);
    linkTo('tools/copy-a');
    await recorded();
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    return p;
  };
  const moving = async () => {
    let moved = false;
    const e = await watching('realpath', (x) => {
      if (moved || x.includes('staging') || !(inFolder(x, SKILL) || inFolder(x, A))) return;
      moved = true;
      linkTo('tools/copy-b');
    }, () => rollbackPending(f.root, f.env));
    expect(moved).toBe(true);
    return e;
  };

  it('the first folder gets its text back', async () => {
    const p = await start();
    expect(await rolledBack(p, OLD, { run: moving })).toEqual({ said: [SKILL], kept: [] });
    expect([read(A), read(B)]).toEqual([OLD, OLD]);
  });

  it('the same, with the staged copy gone: listed', async () => {
    const p = await start();
    unlinkSync(at(backupPath(p.digest, SKILL)));
    const e = await moving();
    expect(e).toBeInstanceOf(ApplyError);
    expect(messageOf(e)).toContain(SKILL);
    expect([read(A), read(B)]).toEqual([NEW, OLD]);
    expect(await pending()).toBeNull();
  });
});

it("the link moved at the rollback's last look at the file, to a folder where a folder has its name: restored in the first folder", async () => {
  await writeRepoFile(f.root, A, OLD);
  linkTo('tools/copy-a');
  await recorded();
  const p = await planned(f, draft('update', [CREATE]));
  await stopped(p);
  mkdirSync(at(B), { recursive: true });
  let moved = false;
  const done = await watching('lstat', (x) => {
    if (moved || x.includes('staging') || !(inFolder(x, SKILL) || inFolder(x, A))) return;
    moved = true;
    linkTo('tools/copy-b');
  }, () => rollbackPending(f.root, f.env));
  expect(moved).toBe(true);
  expect(done).toEqual([SKILL]);
  expect(read(A)).toBe(OLD);
});

describe('--rollback --adopt after the link was moved to a folder that holds the old text', () => {
  const steps = () => at(backupPath(plan.digest, '.izzy-ds/transaction.json'));
  const staged = () => backupPath(plan.digest, SKILL);
  let plan: Plan;
  const lost = async (step: ApplyStep) => {
    for (const x of [A, B]) await writeRepoFile(f.root, x, OLD);
    linkTo('tools/copy-a');
    await recorded();
    plan = await planned(f, draft('update', [step]));
    await stopped(plan);
    rmSync(pendingRecordPath(f.env)); // the per-user record is lost
  };
  const KINDS = [
    { name: 'an overwrite', step: CREATE, after: NEW },
    { name: 'a delete', step: DELETE, after: null },
  ];

  const adopted = (over: Partial<PlannedPath> = {}) => rolledBack(plan, OLD, { run: () => adoptPending(f.root, f.env), of: over });

  it.each(KINDS)('$name: the path is kept unread, with both places, the staged copy and what to do', async ({ step, after }) => {
    await lost(step);
    linkTo('tools/copy-b');
    const { said, kept } = await adopted();
    expect(kept).toEqual([SKILL]);
    namesBoth(said);
    expect([read(A), read(B)]).toEqual([after, OLD]);
    copyFileSync(at(staged()), at(A));
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([]);
  });

  it.each(KINDS)('$name, with the link pointed back: kept all the same, and the message says what to copy where', async ({ step, after }) => {
    await lost(step);
    linkTo('tools/copy-b');
    linkTo('tools/copy-a');
    expect((await adopted()).kept).toEqual([SKILL]);
    expect([read(A), read(B)]).toEqual([after, OLD]);
  });

  it.each(KINDS)('$name, with a copy of the steps that names the other folder: its bytes prove nothing, and the copy is kept', async ({ step, after }) => {
    await lost(step);
    const json = JSON.parse(readFileSync(steps(), 'utf8')) as Record<string, unknown>;
    writeFileSync(steps(), JSON.stringify({ ...json, places: { [SKILL]: 'tools/copy-b/skills/izzy-ds' } }));
    linkTo('tools/copy-b');
    expect((await adopted({ place: B })).kept).toEqual([SKILL]);
    expect([read(A), read(B)]).toEqual([after, OLD]);
  });

  it.each(KINDS)('$name, with the link replaced by a real folder that holds the old text: kept unread', async ({ step, after }) => {
    await lost(step);
    unlinkSync(at('.claude'));
    await writeRepoFile(f.root, SKILL, OLD);
    expect((await adopted()).kept).toEqual([SKILL]);
    expect([read(A), read(SKILL)]).toEqual([after, OLD]);
  });

  it.each(KINDS)("$name, with a copy of the steps from before it held the places: the path is listed and its staged copy kept", async ({ step, after }) => {
    await lost(step);
    const { places: _, ...old } = JSON.parse(readFileSync(steps(), 'utf8')) as Record<string, unknown>;
    writeFileSync(steps(), JSON.stringify(old));
    linkTo('tools/copy-b');
    const { said, kept } = await adopted({ placeUnknown: true });
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain(`${SKILL}: a folder on its path is a link`);
    expect([read(A), read(B)]).toEqual([after, OLD]);
  });

  it.each([['.claude a real folder now', true], ['the link where it was', false]])("the team's own empty folders are never removed: %s", async (_, replaced) => {
    linkTo('tools/copy-a');
    plan = await planned(f, draft('update', [CREATE]));
    await stopped(plan);
    rmSync(pendingRecordPath(f.env));
    if (replaced) {
      unlinkSync(at('.claude'));
      mkdirSync(at('.claude/skills/izzy-ds'), { recursive: true });
    }
    const { kept } = await rolledBack(plan, null, { run: () => adoptPending(f.root, f.env), made: [] });
    expect(kept).toEqual([SKILL]);
    expect(existsSync(at(replaced ? '.claude/skills/izzy-ds' : 'tools/copy-a/skills/izzy-ds'))).toBe(true);
  });

  it.each(['../outside', '/etc', '.git/hooks', 'tools/../..'])('a place that is no folder of the repository (%s): the copy of the steps is not taken over', async (dir) => {
    await lost(CREATE);
    const json = JSON.parse(readFileSync(steps(), 'utf8')) as Record<string, unknown>;
    writeFileSync(steps(), JSON.stringify({ ...json, places: { [SKILL]: dir } }));
    const e = await caught(adoptPending(f.root, f.env));
    expect(messageOf(e)).toContain('no record of its steps');
    expect([read(A), read(B), read(staged())]).toEqual([NEW, OLD, OLD]);
  });

  it('a path with no link: the copy of the steps holds no place, as before', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    expect(readFileSync(at(backupPath(p.digest, '.izzy-ds/transaction.json')), 'utf8')).not.toContain('"places"');
  });
});

it('the link moved while a create makes its folders: none is made in the other folder', async () => {
  linkTo('tools/copy-a');
  mkdirSync(at('tools/copy-b/skills'));
  const p = await planned(f, draft('update', [CREATE]));
  const before = tree('tools/copy-b');
  // the record of the first folder made
  const first = (op: string, args: readonly string[]) => op === 'rename' && existsSync(at('tools/copy-a/skills')) && args.at(-1)!.includes('pending');
  const e = await movingAt(first, () => linkTo('tools/copy-b'), () => applyPlan(f.root, applyOpts(f, p)));
  expect(e).toBeInstanceOf(ApplyError);
  namesBoth(e);
  expect(tree('tools/copy-b')).toEqual(before);
});

describe('the first folder renamed and made again, after a stopped create whose folders the apply made', () => {
  it.each([
    ['empty', 'tools/copy-a'],
    ['with the same folders', `tools/copy-a/skills/izzy-ds`],
  ])('%s: the rollback lists the file and finishes', async (_, made) => {
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    renameSync(at('tools/copy-a'), at('tools/copy-c'));
    mkdirSync(at(made), { recursive: true });
    linkTo('tools/copy-b');
    const { said, kept } = await rolledBack(p, null, { made: [] });
    expect(kept).toEqual([SKILL]);
    namesBoth(said);
    expect([read(`tools/copy-c/${FILE}`), read(A), read(B)]).toEqual([NEW, null, null]);
  });
});

it('a plan with no link: the place check resolves no path for each step', async () => {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 100;
  try {
    const calls = async (n: number) => {
      let count = 0;
      const steps = Array.from({ length: n }, (_, i): ApplyStep => ({ kind: 'create', path: `.claude/skills/izzy-ds/n${n}/f${i}.md`, contents: NEW, owner: 'kit' }));
      const seen = () => {
        if (/plan[\\/]recorded\.ts/.test(new Error().stack ?? '')) count++; // asked for by the place check
      };
      await watching('realpath', seen, async () => applyPlan(f.root, applyOpts(f, await planned(f, draft('update', steps)))));
      for (let i = 0; i < n; i++) expect(read(`.claude/skills/izzy-ds/n${n}/f${i}.md`)).toBe(NEW);
      return count;
    };
    expect(await calls(6)).toBe(await calls(2));
  } finally {
    Error.stackTraceLimit = limit;
  }
});

describe('a link that leads nowhere', () => {
  const LINKS = [
    { name: 'its folder is missing', break: () => linkTo('tools/copy-x') },
    // junctions that lead to each other are left to POSIX: Windows reports them in its own ways
    ...(process.platform === 'win32' ? [] : [{ name: 'a loop', break: () => (linkTo('.claude', 'tools/loop'), linkTo('tools/loop')) }]),
  ];
  const SAID = "runs through the link .claude, which can't be resolved";
  it.each(LINKS)('$name: apply says so', async ({ break: cut }) => {
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE]));
    cut();
    const e = await caught(applyPlan(f.root, applyOpts(f, p)));
    expect(e).toMatchObject({ name: 'PlanError', code: 'stale' });
    expect(messageOf(e)).toContain(SAID);
    expect(messageOf(e)).not.toContain('out of the repository');
  });
  it.each(LINKS)('$name, while a command of the apply runs, and on a resume: apply says so', async ({ break: cut }) => {
    linkTo('tools/copy-a');
    const q = await planned(f, draft('update', [INSTALL, CREATE], { packageManager: 'npm' }));
    const failed = await caught(applyPlan(f.root, applyOpts(f, q, { runner: fakeRunner(() => (cut(), 0)).runner })));
    expect(failed).toBeInstanceOf(ApplyError);
    expect(messageOf(failed)).toContain(SAID);
    expect((await rolledBack(q, null)).kept).toEqual([SKILL]);
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    cut();
    const e = await caught(applyPlan(f.root, applyOpts(f, p)));
    expect(e).toMatchObject({ name: 'PlanError', code: 'stale' });
    expect(messageOf(e)).toContain(SAID);
  });
  it.each(LINKS)('$name, while a command runs after the write: apply says so', async ({ break: cut }) => {
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const e = await caught(applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(() => (cut(), 0)).runner })));
    expect(e).toBeInstanceOf(ApplyError);
    expect(messageOf(e)).toContain(`failed: ${SKILL} ${SAID}`);
  });
  it.each(LINKS)('$name, on the path of a file whose digest is to be recorded: apply says so', async ({ break: cut }) => {
    await writeRepoFile(f.root, A, NEW);
    linkTo('tools/copy-a');
    await recorded();
    const p = await planned(f, draft('update', [CREATE]));
    expect(p.steps.map((x) => x.kind)).toEqual(['record']);
    cut();
    const e = await caught(applyPlan(f.root, applyOpts(f, p)));
    expect(e).toMatchObject({ name: 'PlanError', code: 'stale' });
    expect(messageOf(e)).toContain(SAID);
  });
  it.each(LINKS)('$name: the rollback says so', async ({ break: cut }) => {
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    cut();
    const { said: e } = await rolledBack(p, null);
    expect(messageOf(e)).toContain(SAID);
    expect(messageOf(e)).not.toContain('outside the repository');
    expect(read(A)).toBe(NEW);
  });
});

describe('the first folder is not the recorded one, and the link still leads to its name', () => {
  // the file the apply created isn't there, as before the apply: nothing is said of it, as with no link (issue #246)
  it.each([
    ['empty', 'tools/copy-a', []],
    ['with the same folders', 'tools/copy-a/skills/izzy-ds', ['.claude/skills/izzy-ds', '.claude/skills']],
  ])('after a stopped create, made again %s: only a folder that is there is listed', async (_, made, folders) => {
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    renameSync(at('tools/copy-a'), at('tools/copy-c'));
    mkdirSync(at(made), { recursive: true });
    const { said, kept } = await rolledBack(p, null, { made: [] });
    expect(kept).toEqual([]);
    if (folders.length === 0) expect(said).toEqual([]);
    else for (const rel of folders) expect(messageOf(said)).toContain(`${rel}: it isn't the folder the apply created`);
    expect(read(`tools/copy-c/${FILE}`)).toBe(NEW);
  });

  it('after a stopped overwrite, a copy with the old text in its name: kept and listed', async () => {
    await writeRepoFile(f.root, A, OLD);
    linkTo('tools/copy-a');
    await recorded();
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    renameSync(at('tools/copy-a'), at('tools/copy-c'));
    await writeRepoFile(f.root, A, OLD);
    const { said } = await rollsBackByTheRule(f, p, [{ path: SKILL, place: A, begin: OLD }], () => rollbackPending(f.root, f.env));
    expect(messageOf(said)).toContain("isn't the one that was there when the apply began");
    expect([read(`tools/copy-c/${FILE}`), read(A)]).toEqual([NEW, OLD]);
  });
});

describe('a real folder replaced after a stopped apply', () => {
  const start = async (begin: string | null) => {
    if (begin === null) mkdirSync(at('.claude'));
    else await writeRepoFile(f.root, SKILL, begin);
    if (begin !== null) await recorded();
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    renameSync(at('.claude'), at('tools/renamed'));
    return p;
  };
  const unlinked = (p: Plan, begin: string | null) => rollsBackByTheRule(f, p, [{ path: SKILL, place: SKILL, begin }], () => rollbackPending(f.root, f.env));

  it('by a link to a copy that holds the old text: kept, and neither folder changes', async () => {
    const p = await start(OLD);
    await writeRepoFile(f.root, B, OLD);
    linkTo('tools/copy-b');
    const { said, kept } = await unlinked(p, OLD);
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain(B);
    expect([read(`tools/renamed/${FILE}`), read(B)]).toEqual([NEW, OLD]);
  });

  it('by a link to a copy that holds the new text, the file having been created: kept, and nothing is deleted', async () => {
    const p = await start(null);
    await writeRepoFile(f.root, B, NEW);
    linkTo('tools/copy-b');
    expect((await unlinked(p, null)).kept).toEqual([SKILL]);
    expect([read(`tools/renamed/${FILE}`), read(B)]).toEqual([NEW, NEW]);
  });

  it('by a real folder that holds the old text: with no link, the path is its own place, and it needs nothing', async () => {
    const p = await start(OLD);
    await writeRepoFile(f.root, SKILL, OLD);
    expect(await unlinked(p, OLD)).toEqual({ said: [], kept: [] });
    expect(read(`tools/renamed/${FILE}`)).toBe(NEW);
  });

  it('by a real folder that holds the new text: kept, and nothing is written into it', async () => {
    const p = await start(OLD);
    await writeRepoFile(f.root, SKILL, NEW);
    const e = await caught(rollbackPending(f.root, f.env));
    expect(messageOf(e)).toContain("isn't the one that was there when the apply began");
    expect([read(`tools/renamed/${FILE}`), read(SKILL), read(backupPath(p.digest, SKILL))]).toEqual([NEW, NEW, OLD]);
    expect(await pending()).toBeNull();
  });

  it('by a link to the renamed folder itself: kept', async () => {
    const p = await start(OLD);
    linkTo('tools/renamed');
    expect((await unlinked(p, OLD)).kept).toEqual([SKILL]);
    expect(read(`tools/renamed/${FILE}`)).toBe(NEW);
  });
});

/** Whether this disk tells the two names apart (a file system that folds case, or Unicode forms, does not). */
const tellsApart = (one: string, other: string) => {
  mkdirSync(at(`tools/probe-${one}`));
  return !existsSync(at(`tools/probe-${other}`));
};

it.for([
  ['after the write', (op: string, args: readonly string[]) => op === 'rename' && inFolder(args.at(-1)!, 'new/a.md'), true],
  ['before the apply made a folder', (op: string, args: readonly string[]) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-'), false],
] as const)('a sibling that differs from the first folder only by its Unicode form, %s: another place, and its file stays', async ([, when, after], t) => {
  const [nfc, nfd] = ['caf\u00e9', 'cafe\u0301'];
  if (!tellsApart(nfc, nfd)) return t.skip('this file system takes both spellings for one name');
  mkdirSync(at(`tools/${nfc}`));
  await writeRepoFile(f.root, `tools/${nfd}/new/a.md`, NEW);
  linkTo(`tools/${nfc}`, 'docs');
  const p = await planned(f, draft('init', [{ kind: 'create', path: 'docs/new/a.md', contents: NEW, owner: 'project' }]));
  expect((await stopAt(scope(), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, p)), when)).stopped).toBe(true);
  linkTo(`tools/${nfd}`, 'docs');
  const { kept } = await rollsBackByTheRule(f, p, [{ path: 'docs/new/a.md', place: `tools/${nfc}/new/a.md`, begin: null }], () => rollbackPending(f.root, f.env));
  expect(kept).toEqual(['docs/new/a.md']);
  expect(read(`tools/${nfd}/new/a.md`)).toBe(NEW);
});

it('a first folder that differs from the link only by case: a linked place all the same', async (t) => {
  if (!tellsApart('x', 'X')) return t.skip('this file system folds case');
  await writeRepoFile(f.root, `.Claude/${FILE}`, OLD);
  await writeRepoFile(f.root, B, OLD);
  linkTo('.Claude');
  await recorded();
  const p = await planned(f, draft('update', [CREATE]));
  await stopped(p);
  expect(readFileSync(at(backupPath(p.digest, '.izzy-ds/transaction.json')), 'utf8')).toContain('"places"');
  linkTo('tools/copy-b');
  expect((await rolledBack(p, OLD, { of: { place: `.Claude/${FILE}` } })).kept).toEqual([SKILL]);
  expect([read(`.Claude/${FILE}`), read(B)]).toEqual([NEW, OLD]);
});

describe('an apply stopped while it makes a folder below the link, the link where it was', () => {
  const CASES = [
    ['the folder under its temporary name', (op: string, args: readonly string[]) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-')],
    ['the file under its temporary name', (op: string, args: readonly string[]) => op === 'open' && inFolder(path.dirname(args[0]!), 'copy-a/skills/izzy-ds') && path.basename(args[0]!).startsWith('.izzy-tmp-')],
  ] as const;
  it.each(CASES)('%s: a resume finishes', async (_, when) => {
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE]));
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p)), when)).stopped).toBe(true);
    await applyPlan(f.root, applyOpts(f, p));
    expect(Object.keys(tree('tools/copy-a'))).toEqual(['tools/copy-a/skills', 'tools/copy-a/skills/izzy-ds', A]);
    expect(read(A)).toBe(NEW);
  });
});

describe('a folder below the link that the apply did not place, holding the very text the apply was to write', () => {
  const making = (op: string, args: readonly string[]) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-');
  const placing = (op: string, args: readonly string[]) => op === 'rename' && path.basename(args[0]!).startsWith('.izzy-tmp-') && inFolder(args[1]!, 'copy-a/skills');
  /** The apply stopped right before `when`; then the team clears the temporary folder and makes the file itself. */
  const teamFirst = async (when: typeof making) => {
    linkTo('tools/copy-a');
    const p = await planned(f, draft('update', [CREATE]));
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), when)).stopped).toBe(true);
    for (const e of readdirSync(at('tools/copy-a'))) rmdirSync(at(`tools/copy-a/${e}`));
    await writeRepoFile(f.root, A, NEW);
    return p;
  };

  it('made under its temporary name only: the file stays, and is listed', async () => {
    const p = await teamFirst(placing);
    const { said, kept } = await rolledBack(p, null, { made: [] });
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain("its folder .claude/skills isn't one izzy-ds placed there");
    expect(read(A)).toBe(NEW);
  });

  it('the same, with its identity taken on a file system with no birth time: the file stays, and is listed', async () => {
    const p = await teamFirst(placing);
    // test input: the record such a file system leaves, its next folder given the removed one's inode
    const file = pendingRecordPath(f.env);
    const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { segments: Record<string, object> }> };
    const team = lstatSync(at('tools/copy-a/skills'), { bigint: true });
    for (const r of Object.values(all.transactions)) r.segments['.claude/skills'] = { dev: String(team.dev), ino: String(team.ino), link: false, birth: '0', placed: false };
    writeFileSync(file, JSON.stringify(all));
    expect((await rolledBack(p, null, { made: [] })).kept).toEqual([SKILL]);
    expect(read(A)).toBe(NEW);
  });

  it('never made: the file stays, and its folder is listed', async () => {
    await teamFirst(making);
    const e = await caught(rollbackPending(f.root, f.env));
    expect(messageOf(e)).toContain(".claude/skills: it wasn't there when the apply began, and izzy-ds has no record of making it");
    expect(read(A)).toBe(NEW);
    expect(await pending()).toBeNull();
  });
});

describe('the recorded place, reached in a way izzy-ds never writes through', () => {
  const start = async () => {
    await writeRepoFile(f.root, A, OLD);
    linkTo('tools/copy-a');
    await recorded();
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p);
    return p;
  };

  it("a link deeper than the agent folder: the kit's file is kept", async () => {
    const p = await start();
    unlinkSync(at('.claude'));
    mkdirSync(at('.claude'));
    linkTo('tools/copy-a/skills', '.claude/skills');
    const { said, kept } = await rolledBack(p, OLD);
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain('a symlinked folder leads this kit file elsewhere');
    expect(read(A)).toBe(NEW);
  });

  it("a record that names izzy-ds's own folder: nothing is restored there", async () => {
    const p = await start();
    // test input: a plan never holds such a place (finalizePlan refuses it), so the record is edited
    const state = '.izzy-ds/cache/copy/skills/izzy-ds';
    await writeRepoFile(f.root, `${state}/SKILL.md`, NEW);
    const { dev, ino } = lstatSync(at(state), { bigint: true });
    const file = pendingRecordPath(f.env);
    const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { real: Record<string, object>; places: Record<string, string> }> };
    for (const r of Object.values(all.transactions)) {
      r.real[SKILL] = { dir: state, dev: String(dev), ino: String(ino) };
      r.places[SKILL] = state;
    }
    writeFileSync(file, JSON.stringify(all));
    linkTo('.izzy-ds/cache/copy');
    const { said, kept } = await rolledBack(p, OLD, { of: { place: `${state}/SKILL.md` } });
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain('where izzy-ds restores nothing');
    expect([read(A), read(`${state}/SKILL.md`)]).toEqual([NEW, NEW]);
  });
});

// Where issue #224's rule meets issue #223's: one rollback, a linked kit file whose link moved and a manifest a merge changed.
it('a stopped update, then the link moved and the manifest changed by a merge: one rollback keeps both and names their copies', async () => {
  linkTo('tools/copy-a');
  for (const rel of [A, B]) await writeRepoFile(f.root, rel, OLD);
  await recorded();
  const begin = readFileSync(at(MANIFEST_PATH), 'utf8');
  const p = await planned(f, draft('update', [CREATE]));
  await stopped(p);
  linkTo('tools/copy-b');
  const m = await loadManifest(f.root);
  await saveManifest(f.root, { ...m, files: { ...m.files, 'docs/merged.md': { digest: sha256(TEAM), source: null } } });
  const merged = readFileSync(at(MANIFEST_PATH), 'utf8');

  const { said, kept } = await rolledBack(p, OLD);

  expect(kept).toEqual([SKILL]);
  namesBoth(said);
  expect([read(A), read(B)]).toEqual([NEW, OLD]);
  expect(messageOf(said)).toContain(`${MANIFEST_PATH}: `);
  expect(readFileSync(at(MANIFEST_PATH), 'utf8')).toBe(merged);
  const copy = backupPath(p.digest, MANIFEST_PATH);
  expect(messageOf(said)).toContain(copy);
  expect(read(copy)).toBe(begin);
});
