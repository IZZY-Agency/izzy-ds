// Issue #232: what an apply stopped below a linked agent folder leaves at the link's target (its temporary file, its temporary
// folder, the folders it made) is removed by `apply --rollback`, or named. Repos, files and dates are test inputs.
import { chmodSync, existsSync, lstatSync, mkdirSync, promises, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, adoptPending, applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { limit } from '../helpers/limits.js';
import { writeRepoFile } from '../support/repo.js';
import { TODAY, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { rollsBackByTheRule } from './helpers/rollback-rule.js';
import { readTreeFoldersAndLinks } from './helpers/tree.js';

const SKILL = '.claude/skills/izzy-ds/SKILL.md';
const A = 'tools/copy-a';
const B = 'tools/copy-b';
const MADE = [`${A}/skills`, `${A}/skills/izzy-ds`];
const FILE = `${A}/skills/izzy-ds/SKILL.md`;
const OLD = 'skill 1\n';
const NEW = 'skill 2\n';
const TEAM = "the team's own file\n";
const CREATE: ApplyStep = { kind: 'create', path: SKILL, contents: NEW, owner: 'kit' };
const INSTALL: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };

let f: Fixture;
let undo = () => {};
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
  for (const dir of [A, B]) mkdirSync(at(dir), { recursive: true });
  linkTo(A);
});
afterEach(async () => {
  undo();
  await releaseStops();
  await dropFixture(f);
});

const at = (rel: string) => path.join(f.root, ...rel.split('/'));
/** `link` leads to `target`. A junction on Windows: it needs no privilege, and its target is absolute. */
const linkTo = (target: string, link = '.claude') => {
  if (lstatSync(at(link), { throwIfNoEntry: false }) !== undefined) unlinkSync(at(link));
  if (process.platform === 'win32') symlinkSync(at(target), at(link), 'junction');
  else symlinkSync(path.relative(path.dirname(at(link)), at(target)), at(link));
};
/** Every entry below `rel`, with each file's text (null: a folder). */
const tree = (rel: string): Record<string, string | null> =>
  Object.fromEntries(
    readdirSync(at(rel), { withFileTypes: true }).flatMap((e): [string, string | null][] =>
      e.isDirectory() ? [[`${rel}/${e.name}`, null], ...Object.entries(tree(`${rel}/${e.name}`))] : [[`${rel}/${e.name}`, readFileSync(at(`${rel}/${e.name}`), 'utf8')]],
    ),
  );
const caught = (p: Promise<unknown>): Promise<unknown> => p.then((r) => r, (e: unknown) => e);
const messageOf = (e: unknown) => {
  expect(e).toBeInstanceOf(ApplyError);
  return (e as Error).message;
};
const temp = (p: Plan) => `${A}/skills/izzy-ds/${tempNameFor(p.digest, 'file', SKILL)}`;
type When = (op: string, args: readonly string[]) => boolean;
const stopped = async (p: Plan, when: When, after: boolean, n = 1) => {
  expect((await stopAt([f.root, realpathSync.native(f.root)], { n, after }, () => applyPlan(f.root, applyOpts(f, p)), when)).stopped).toBe(true);
};
const renaming = (p: Plan): When => (op, args) => op === 'rename' && path.basename(args[0]!) === path.basename(temp(p));
/** The apply that creates SKILL.md, killed right before the rename of its temporary file onto it (issue #232). */
const killed = async (): Promise<Plan> => {
  const p = await planned(f, draft('update', [CREATE]));
  await stopped(p, renaming(p), false);
  expect(tree(A)).toEqual({ [MADE[0]!]: null, [MADE[1]!]: null, [temp(p)]: NEW });
  return p;
};
/** The same, killed right after that rename. */
const written = async (): Promise<Plan> => {
  const p = await planned(f, draft('update', [CREATE]));
  await stopped(p, renaming(p), true);
  return p;
};
const rolledBack = (p: Plan, run: () => Promise<unknown> = () => rollbackPending(f.root, f.env), made: readonly string[] = MADE) =>
  rollsBackByTheRule(f, p, [{ path: SKILL, place: FILE, begin: null }], run, made);
const cli = async () => {
  const said: string[] = [];
  const io = { root: f.root, env: f.env, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s), today: () => TODAY };
  const code = await applyCommand({ rollback: true }, io);
  return { code, said: said.join('') };
};
const editRecord = (edit: (r: { segments: Record<string, object> }) => void) => {
  const file = pendingRecordPath(f.env);
  const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { segments: Record<string, object> }> };
  for (const r of Object.values(all.transactions)) edit(r);
  writeFileSync(file, JSON.stringify(all));
};
const makingFolder: When = (op, args) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-');
const placingFolder: When = (op, args) => op === 'rename' && path.basename(args[0]!).startsWith('.izzy-tmp-') && path.basename(args[1]!) === 'skills';
const placingInner: When = (op, args) => op === 'rename' && path.basename(args[0]!).startsWith('.izzy-tmp-') && path.basename(args[1]!) === 'izzy-ds';
const tempFolder = (p: Plan, rel: string) => `${A}/${path.posix.join(path.posix.dirname(rel), tempNameFor(p.digest, 'dir', `.claude/${rel}`))}`;
/** Every entry a rollback that finished lists, whole and in its order; the one of SKILL.md, whose words are issue #224's, by its path. */
const entries = (said: unknown): string[] => {
  const text = typeof said === 'string' ? said : messageOf(said);
  const list = /^(?:izzy-ds apply: )?the rollback finished, but izzy-ds kept what it couldn't safely undo: (.*)\.\n?$/s.exec(text)?.[1];
  expect(list, text).toBeDefined();
  return list!.split(/\. (?=(?:\.claude|tools)\/[^ ]*: )/).map((entry) => (entry.startsWith(`${SKILL}: `) ? SKILL : entry));
};
const LEFT = '; izzy-ds left it as it is';
const NOT_LOOKED = `; a link is on that path now, so izzy-ds didn't look there: check where the folder went before you delete anything${LEFT}`;
const NOT_SEEN = `; izzy-ds can't look there (EACCES), so it doesn't know whether what is there is the folder the apply made: check that before you delete anything${LEFT}`;
const CHECK = 'look into it once you can, and delete it once it is empty';
const toUndo = (dir: string) => `. To undo it in the folder the apply worked in, delete ${dir}, if the apply created it`;
const holds = (rel: string) => `.claude/${rel}: the apply made it in ${A}/${rel}, and it isn't empty; delete it once it is${LEFT}`;

describe('an apply stopped below a linked folder, the link where it was', () => {
  it('killed right before the rename of its temporary file: the rollback leaves nothing of it', async () => {
    const p = await killed();
    expect((await rolledBack(p)).said).toEqual([]);
    expect(tree(A)).toEqual({});
    expect(existsSync(at('.claude'))).toBe(true);
  });

  it('the same through the CLI: it says that it restored no file, and leaves nothing of it', async () => {
    await killed();
    expect({ ...(await cli()), left: tree(A) }).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n', left: {} });
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it.each([1, 2])('killed right after it made folder %i under its temporary name: nothing is left', async (n) => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, (op, args) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-'), true, n);
    const left = Object.keys(tree(A));
    expect(left).toHaveLength(n);
    expect(path.basename(left.at(-1)!)).toMatch(/^\.izzy-tmp-/);
    expect((await rolledBack(p, undefined, [...MADE, ...left])).said).toEqual([]);
    expect(tree(A)).toEqual({});
  });

  it('killed right before the rename over a file that was there: only the temporary file goes', async () => {
    await writeRepoFile(f.root, FILE, OLD);
    const m = await loadManifest(f.root);
    await saveManifest(f.root, { ...m, files: { ...m.files, [SKILL]: { digest: sha256(OLD), source: null } } });
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    expect(tree(A)[temp(p)]).toBe(NEW);
    expect((await rollsBackByTheRule(f, p, [{ path: SKILL, place: FILE, begin: OLD }], () => rollbackPending(f.root, f.env))).said).toEqual([]);
    expect(tree(A)).toEqual({ [MADE[0]!]: null, [MADE[1]!]: null, [FILE]: OLD });
  });

  it("a folder it made that holds the team's own file stays, and isn't listed", async () => {
    const p = await killed();
    await writeRepoFile(f.root, `${A}/skills/team.md`, TEAM);
    expect((await rolledBack(p)).said).toEqual([]);
    expect(tree(A)).toEqual({ [MADE[0]!]: null, [`${A}/skills/team.md`]: TEAM });
  });

  it('an entry under a temporary name izzy-ds did not make stays', async () => {
    const p = await killed();
    const other = `${A}/skills/izzy-ds/.izzy-tmp-0123456789abcdef`;
    await writeRepoFile(f.root, other, TEAM);
    expect((await rolledBack(p)).said).toEqual([]);
    expect(tree(A)).toEqual({ [MADE[0]!]: null, [MADE[1]!]: null, [other]: TEAM });
  });

  it('an empty folder the team made in the place of the one the apply made stays, and is listed', async () => {
    const p = await killed();
    renameSync(at(MADE[1]!), at('tools/away'));
    mkdirSync(at(MADE[1]!));
    const { said } = await rolledBack(p, undefined, [MADE[0]!]);
    expect(entries(said)).toEqual([SKILL, `.claude/skills/izzy-ds: it isn't the folder the apply created${LEFT}`, holds('skills')]);
    expect(tree(A)).toEqual({ [MADE[0]!]: null, [MADE[1]!]: null });
  });

  it('an apply whose command fails, rolled back by itself: nothing is left', async () => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    messageOf(await caught(applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(() => 1).runner }))));
    expect({ left: tree(A), pending: (await loadJournal(f.root)).pending }).toEqual({ left: {}, pending: null });
  });
});

describe('the link moved after the stop, to a folder that holds the same names', () => {
  /** Every entry of copy-b the calls of node:fs/promises name while `run` runs, by the call. */
  const touchedInB = async (run: () => Promise<unknown>) => {
    const fsp = promises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const OPS = ['open', 'opendir', 'readFile', 'readdir', 'rm', 'rmdir', 'unlink', 'rename', 'mkdir', 'chmod', 'writeFile', 'lstat', 'stat', 'realpath', 'readlink', 'access'];
    const real = OPS.map((op) => [op, fsp[op]!] as const);
    const touched: string[] = [];
    // these work on the entry itself; every other call follows a link at the end of its path
    const ITSELF = ['lstat', 'readlink', 'rm', 'rmdir', 'unlink', 'rename', 'mkdir'];
    const reaches = (op: string, p: string) => {
      const real = (q: string) => {
        try {
          return realpathSync.native(q);
        } catch {
          return null;
        }
      };
      const dir = real(path.dirname(p));
      const end = (ITSELF.includes(op) ? null : real(p)) ?? (dir === null ? null : path.join(dir, path.basename(p)));
      return end === null ? '..' : path.relative(realpathSync.native(at(B)), end).split(path.sep).join('/') || '.';
    };
    for (const [op, call] of real) {
      fsp[op] = (...args) => {
        for (const a of args) if (typeof a === 'string' && path.isAbsolute(a) && !reaches(op, a).startsWith('..')) touched.push(`${op} ${reaches(op, a)}`);
        return call(...args);
      };
    }
    syncBuiltinESMExports();
    try {
      await run();
    } finally {
      for (const [op, call] of real) fsp[op] = call;
      syncBuiltinESMExports();
    }
    return touched;
  };
  // Every look the rollback takes at copy-b (`.`: the folder itself), repeats included: only where the path leads now, to see
  // that the link moved. All are among the nine the code from before issue #232's fix (1bc5bcf6) makes: its rollback was run
  // in this case, and its lookups were listed. The first two are the check of who owns the made folders (`ownState`), which
  // Windows has none of; the other three are the restore's look at where the path leads now (`placeAt`, `linkNote`)
  const OWNERS = process.platform === 'win32' ? [] : ['lstat skills', 'lstat skills/izzy-ds'];
  const LOOKUPS = [...OWNERS, 'lstat skills/izzy-ds', 'realpath .', 'realpath skills/izzy-ds'];
  /** copy-b: the folders, a file at the same path, and files under the very temporary names of the apply (test input). */
  const moved = async (p: Plan) => {
    for (const rel of ['skills/izzy-ds/SKILL.md', `skills/izzy-ds/${path.basename(temp(p))}`]) await writeRepoFile(f.root, `${B}/${rel}`, NEW);
    linkTo(B);
    return tree(B);
  };

  it('the probe sees a call that follows the link itself, and every repeat of one', async () => {
    linkTo(B);
    const link = at('.claude');
    const touched = await touchedInB(async () => {
      for (const call of [promises.stat, promises.realpath, promises.readdir, promises.stat]) await call(link);
      await (await promises.opendir(link)).close();
      await promises.lstat(link); // the link's own entry, not where it leads
      await promises.readlink(link);
    });
    expect(touched).toEqual(['stat .', 'realpath .', 'readdir .', 'stat .', 'opendir .']);
  });

  it('before the write: the leftovers go from the first folder, and nothing in the other is read or changed', async () => {
    const p = await killed();
    const before = await moved(p);
    let r: Awaited<ReturnType<typeof rolledBack>> | undefined;
    // the rule's own reads are node:fs's, so only the rollback's are seen here
    const touched = await touchedInB(async () => (r = await rolledBack(p)));
    expect(touched.sort()).toEqual(LOOKUPS);
    expect(r!.kept).toEqual([SKILL]);
    expect(entries(r!.said)).toEqual([SKILL]);
    expect(tree(A)).toEqual({});
    expect(tree(B)).toEqual(before);
  });

  it('to a folder whose own are empty: they stay', async () => {
    const p = await killed();
    mkdirSync(at(`${B}/skills/izzy-ds`), { recursive: true });
    linkTo(B);
    expect(entries((await rolledBack(p)).said)).toEqual([SKILL]);
    expect([tree(A), Object.keys(tree(B))]).toEqual([{}, [`${B}/skills`, `${B}/skills/izzy-ds`]]);
  });

  it('after the write: the file is kept, and so are the folders that hold it, each with its place; done by hand, nothing is left', async () => {
    const p = await written();
    const before = await moved(p);
    const { said } = await rolledBack(p);
    expect(entries(said)).toEqual([SKILL, holds('skills/izzy-ds'), holds('skills')]);
    expect(tree(B)).toEqual(before);
    unlinkSync(at(FILE));
    for (const dir of [...MADE].reverse()) rmdirSync(at(dir)); // each is empty by then, as the lines say
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([]);
  });

  it('the same through the CLI: the printed lines', async () => {
    const p = await written();
    await moved(p);
    const { code, said } = await cli();
    expect(code).toBe(2);
    expect(said).toMatch(/^izzy-ds apply: .*\.\n$/);
    expect(entries(said)).toEqual([SKILL, holds('skills/izzy-ds'), holds('skills')]);
  });

  it.each([
    ['in the inner folder', 'skills/izzy-ds/README.md'],
    ['in the outer folder', 'skills/README.md'],
  ])("before the write, the team's own file %s: that stays, and no folder is listed (finding 6)", async (_, rel) => {
    const p = await killed();
    await writeRepoFile(f.root, `${A}/${rel}`, TEAM);
    await moved(p);
    const { said, kept } = await rolledBack(p);
    expect(kept).toEqual([SKILL]);
    expect(entries(said)).toEqual([SKILL]);
    expect(tree(A)[`${A}/${rel}`]).toBe(TEAM);
    expect(tree(A)[temp(p)]).toBeUndefined();
  });

  it('a folder there that is not the one the apply made is neither removed nor listed', async () => {
    const p = await killed();
    renameSync(at(MADE[0]!), at('tools/away'));
    mkdirSync(at(MADE[1]!), { recursive: true });
    await moved(p);
    const { said } = await rolledBack(p, undefined, []);
    expect(entries(said)).toEqual([SKILL]);
    expect(Object.keys(tree(A))).toEqual(MADE);
  });

  it('a folder izzy-ds can not tell for its own (no birth time), with a file in it: listed with its place', async () => {
    const p = await killed();
    await writeRepoFile(f.root, `${A}/skills/izzy-ds/team.md`, TEAM);
    // test input: the record of a folder made, and not yet marked placed, on a file system that keeps no birth time
    editRecord((r) => (r.segments['.claude/skills/izzy-ds'] = { ...r.segments['.claude/skills/izzy-ds'], birth: '0', placed: false }));
    await moved(p);
    const { said } = await rolledBack(p);
    expect(entries(said)).toEqual([SKILL, `.claude/skills/izzy-ds: izzy-ds never placed it there${LEFT}${toUndo(MADE[1]!)}`, holds('skills')]);
  });
});

describe('a leftover that is named', () => {
  it('the first folder is itself a link now: nothing is removed through it, and the folders are named', async () => {
    const p = await killed();
    renameSync(at(A), at('tools/copy-c'));
    linkTo('tools/copy-c', A);
    const before = tree('tools/copy-c');
    const { said, kept } = await rolledBack(p, undefined, []);
    expect(kept).toEqual([SKILL]);
    // nothing is looked at there, so no temporary file is said to be there
    expect(entries(said)).toEqual([SKILL, ...['skills/izzy-ds', 'skills'].map((rel) => `.claude/${rel}: the apply made it in ${A}/${rel}${NOT_LOOKED}`)]);
    expect(tree('tools/copy-c')).toEqual(before);
  });

  it('the same, stopped before the folder was put in its place: it is not said to be there (finding 7)', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, placingFolder, false);
    renameSync(at(A), at('tools/copy-c'));
    mkdirSync(at(`${B}/skills`)); // the team's own, empty
    linkTo(B, A);
    expect(entries((await rolledBack(p, undefined, [])).said)).toEqual([
      SKILL,
      `.claude/skills: the apply was putting it in ${A}/skills when it stopped, and its temporary name was ${path.basename(tempFolder(p, 'skills'))}${NOT_LOOKED}`,
    ]);
    expect(Object.keys(tree(B))).toEqual([`${B}/skills`]);
  });

  it('the same with --adopt: no record says whether it made them, and the place is named all the same', async () => {
    const p = await killed();
    rmSync(pendingRecordPath(f.env));
    renameSync(at(A), at('tools/copy-c'));
    linkTo('tools/copy-c', A);
    const { said } = await rolledBack(p, () => adoptPending(f.root, f.env), []);
    expect(entries(said)).toEqual([SKILL, ...['skills/izzy-ds', 'skills'].map((rel) => `.claude/${rel}: the plan needed it in ${A}/${rel}, and izzy-ds has no record of making it${NOT_LOOKED}`)]);
  });

  it.each([
    ['the link where it was', false, false],
    ['the link moved', true, false],
    ['the link moved, with --adopt', true, true],
  ])('a link in the place of a folder the apply made, %s: the same line as for a link above it', async (_, move, adopt) => {
    const p = await killed();
    if (adopt) rmSync(pendingRecordPath(f.env));
    renameSync(at(MADE[0]!), at('tools/away'));
    mkdirSync(at('tools/other'));
    linkTo('tools/other', MADE[0]);
    if (move) linkTo(B);
    const { said } = await rolledBack(p, adopt ? () => adoptPending(f.root, f.env) : undefined, []);
    const known = (rel: string) => (adopt ? `the plan needed it in ${A}/${rel}, and izzy-ds has no record of making it` : `the apply made it in ${A}/${rel}`);
    expect(entries(said)).toEqual([SKILL, ...['skills/izzy-ds', 'skills'].map((rel) => `.claude/${rel}: ${known(rel)}${NOT_LOOKED}`)]);
    expect([Object.keys(tree('tools/away')), tree('tools/other')]).toEqual([['tools/away/izzy-ds', `tools/away/izzy-ds/${path.basename(temp(p))}`], {}]);
  });

  it('the first folder is gone: nothing is there to remove, and no folder is named', async () => {
    const p = await killed();
    renameSync(at(A), at('tools/copy-c'));
    linkTo(B);
    const before = tree('tools/copy-c');
    expect(entries((await rolledBack(p, undefined, [])).said)).toEqual([SKILL]);
    expect(tree('tools/copy-c')).toEqual(before);
  });

  it("with no link on its path, a folder it made that holds the team's file stays unsaid, as before", async () => {
    unlinkSync(at('.claude'));
    mkdirSync(at('.claude'));
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), true);
    await writeRepoFile(f.root, '.claude/skills/team.md', TEAM);
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([SKILL]);
    expect(Object.keys(tree('.claude'))).toEqual(['.claude/skills', '.claude/skills/team.md']);
  });

  it.each([1, 2])('the same, with the temporary name of folder %i there, or an empty folder: they stay', async (n) => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, (op, args) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-'), true, n);
    if (n === 2) rmdirSync(at(Object.keys(tree(A)).at(-1)!)); // the first folder is empty then
    renameSync(at(A), at('tools/copy-c'));
    linkTo('tools/copy-c', A);
    const before = tree('tools/copy-c');
    expect(Object.keys(before)).toHaveLength(1);
    await rolledBack(p, undefined, []);
    expect(tree('tools/copy-c')).toEqual(before);
  });

  it('the same, stopped before it made a folder: none is named', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, (op, args) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-'), false);
    renameSync(at(A), at('tools/copy-c'));
    linkTo('tools/copy-c', A);
    expect(entries((await rolledBack(p, undefined, [])).said)).toEqual([SKILL]);
  });

  // a folder nobody may write to refuses the removal; root may, and Windows keeps no such mode
  describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('it can not be removed', () => {
    const locked = async (dir: string, run: () => Promise<void>) => {
      chmodSync(at(dir), 0o555);
      try {
        await run();
      } finally {
        chmodSync(at(dir), 0o755);
      }
    };

    const stuck = (p: Plan, rel: string) => `${tempFolder(p, rel)}: it is a temporary folder of the apply, and it couldn't be removed; delete it once it is empty${LEFT}`;

    it('the temporary file, and the folders that hold it', async () => {
      const p = await killed();
      await locked(MADE[1]!, async () => {
        const { said } = await rolledBack(p);
        expect(entries(said)).toEqual([`${temp(p)}: it is a temporary file of the apply, and it couldn't be removed; delete it${LEFT}`, holds('skills/izzy-ds'), holds('skills')]);
      });
      expect(Object.keys(tree(A))).toEqual([...MADE, temp(p)]);
    });

    it('an empty folder with no link on its path: named too', async () => {
      unlinkSync(at('.claude'));
      mkdirSync(at('.claude'));
      const p = await planned(f, draft('update', [CREATE]));
      await stopped(p, renaming(p), true);
      await locked('.claude', async () => {
        const said = await caught(rollbackPending(f.root, f.env));
        expect({ lists: entries(said), restored: (said as ApplyError).restored }).toEqual({ lists: [`.claude/skills: the apply made it in .claude/skills, and it couldn't be removed; delete it${LEFT}`], restored: [SKILL] });
      });
      expect((await loadJournal(f.root)).pending).toBeNull();
      expect(Object.keys(tree('.claude'))).toEqual(['.claude/skills']);
    });

    it.each([
      [1, 'skills', A],
      [2, 'skills/izzy-ds', `${A}/skills`],
    ])('folder %i under its temporary name (finding 4)', async (n, rel, parent) => {
      const p = await planned(f, draft('update', [CREATE]));
      await stopped(p, makingFolder, true, n);
      await locked(parent, async () => {
        const { said } = await rolledBack(p);
        expect(entries(said)).toEqual([stuck(p, rel), ...(n === 2 ? [holds('skills')] : [])]);
      });
      expect(Object.keys(tree(A)).at(-1)).toBe(tempFolder(p, rel));
    });

    it('the same through the CLI: it does not say that all is well', async () => {
      const p = await planned(f, draft('update', [CREATE]));
      await stopped(p, makingFolder, true);
      await locked(A, async () => {
        const { code, said } = await cli();
        expect(code).toBe(2);
        expect(entries(said)).toEqual([stuck(p, 'skills')]);
      });
    });

    describe('a folder that can not be read (finding 5)', () => {
      /** The rollback `run`, while `dir` can be written and searched but not read; its mode is back before the rule looks. */
      const unread = (dir: string, run: () => Promise<unknown>) => async () => {
        chmodSync(at(dir), 0o300);
        try {
          return await run();
        } finally {
          chmodSync(at(dir), 0o755);
        }
      };

      /** The rollback `run`, while the first folder the apply made can't be searched: nothing in it can be looked at. */
      const shut = async (run: () => Promise<unknown> = () => rollbackPending(f.root, f.env)) => {
        chmodSync(at(MADE[0]!), 0o000);
        try {
          return await run();
        } finally {
          chmodSync(at(MADE[0]!), 0o755);
        }
      };

      it("one the apply made: kept and named, and so is the folder above it; the rollback finishes", async () => {
        const p = await killed();
        await writeRepoFile(f.root, `${MADE[1]}/team.md`, TEAM);
        const { said } = await rolledBack(p, unread(MADE[1]!, () => rollbackPending(f.root, f.env)));
        expect(entries(said)).toEqual([`.claude/skills/izzy-ds: the apply made it in ${MADE[1]}, and it can't be read (EACCES); look into it, and delete it if it is empty${LEFT}`, holds('skills')]);
        expect(tree(A)).toEqual({ [MADE[0]!]: null, [MADE[1]!]: null, [`${MADE[1]}/team.md`]: TEAM });
      });

      it.each([
        ['the link moved', true],
        ['the link where it was', false],
      ])('with --adopt, %s: listed, and the rollback finishes', async (_, move) => {
        const p = await killed();
        rmSync(pendingRecordPath(f.env));
        if (move) linkTo(B);
        const { said } = await rolledBack(p, unread(MADE[1]!, () => adoptPending(f.root, f.env)));
        const line = (rel: string, why: string) => `.claude/${rel}: it wasn't there when the apply began, and izzy-ds has no record of making it; ${why}${LEFT}${move ? toUndo(`${A}/${rel}`) : ''}`;
        expect(entries(said)).toEqual([SKILL, line('skills/izzy-ds', "it can't be read (EACCES)"), line('skills', 'it holds files izzy-ds never wrote')]);
      });

      it('one that can not even be looked at: named', async () => {
        const p = await killed();
        const { said } = await rolledBack(p, () => shut());
        expect(entries(said)).toEqual([
          SKILL,
          `${temp(p)}: a temporary file of the apply may be there, and izzy-ds can't look (EACCES); delete it if it is${LEFT}`,
          `.claude/skills/izzy-ds: the apply made it in ${MADE[1]}${NOT_SEEN}`,
          `.claude/skills: the apply made it in ${MADE[0]}, and it can't be read (EACCES); look into it, and delete it if it is empty${LEFT}`,
        ]);
      });

      it('the same, stopped while a folder in it had its temporary name: that is named as the temporary file is', async () => {
        const p = await planned(f, draft('update', [CREATE]));
        await stopped(p, makingFolder, true, 2);
        const { said } = await rolledBack(p, () => shut());
        const maybe = (what: 'file' | 'folder', rel: string) => `${rel}: a temporary ${what} of the apply may be there, and izzy-ds can't look (EACCES); ${what === 'file' ? 'delete it if it is' : CHECK}${LEFT}`;
        expect(entries(said)).toEqual([
          SKILL,
          maybe('file', temp(p)),
          maybe('folder', tempFolder(p, 'skills/izzy-ds')),
          `.claude/skills: the apply made it in ${MADE[0]}, and it can't be read (EACCES); look into it, and delete it if it is empty${LEFT}`,
        ]);
        expect(Object.keys(tree(A))).toEqual([MADE[0], tempFolder(p, 'skills/izzy-ds')]);
      });

      it.each([
        ['written', () => written()],
        ['stopped before its write', () => killed()],
      ])('another folder in its place, that can not be searched, the file %s: whether it is there is not known, so it is listed with the rest', async (_, stop) => {
        const p = await stop();
        renameSync(at(MADE[1]!), at('tools/away'));
        mkdirSync(at(MADE[1]!), { mode: 0o000 });
        const said = await caught(rollbackPending(f.root, f.env));
        chmodSync(at(MADE[1]!), 0o755);
        expect(entries(said)).toEqual([
          SKILL,
          `${temp(p)}: a temporary file of the apply may be there, and izzy-ds can't look (EACCES); delete it if it is${LEFT}`,
          `.claude/skills/izzy-ds: it isn't the folder the apply created${LEFT}`,
          holds('skills'),
        ]);
        expect(messageOf(said)).toContain(`${SKILL}: its folder .claude/skills/izzy-ds isn't the one the apply created`);
        expect((await loadJournal(f.root)).pending).toBeNull();
      });

      it('the same, one recorded and not marked placed: what is known of it is said', async () => {
        const p = await killed();
        editRecord((r) => (r.segments['.claude/skills/izzy-ds'] = { ...r.segments['.claude/skills/izzy-ds'], placed: false })); // test input: a stop right after its rename
        const { said } = await rolledBack(p, () => shut());
        expect(entries(said)).toContain(`.claude/skills/izzy-ds: the apply was putting it in ${MADE[1]} when it stopped, and its temporary name was ${path.basename(tempFolder(p, 'skills/izzy-ds'))}${NOT_SEEN}`);
      });

      it('the same with --adopt: named too', async () => {
        const p = await killed();
        rmSync(pendingRecordPath(f.env));
        const { said } = await rolledBack(p, () => shut(() => adoptPending(f.root, f.env)));
        expect(entries(said)).toContain(`.claude/skills/izzy-ds: the plan needed it in ${MADE[1]}, and izzy-ds has no record of making it${NOT_SEEN}`);
      });

      it("the same, with the team's own empty folder in its place: it is not said to be the apply's", async () => {
        const p = await killed();
        renameSync(at(MADE[1]!), at('tools/away'));
        mkdirSync(at(MADE[1]!));
        const { said } = await rolledBack(p, () => shut());
        expect(entries(said)).toContain(`.claude/skills/izzy-ds: the apply made it in ${MADE[1]}${NOT_SEEN}`);
        expect(Object.keys(tree(A))).toEqual(MADE);
      });
    });

    it('an empty folder', async () => {
      const p = await killed();
      await locked(A, async () => {
        const { said } = await rolledBack(p);
        expect(entries(said)).toEqual([`.claude/skills: the apply made it in ${A}/skills, and it couldn't be removed; delete it${LEFT}`]);
      });
      expect(Object.keys(tree(A))).toEqual([MADE[0]]);
    });
  });
});

describe('a stop around the save of a folder\'s identity: below a link the rollback does what it does without one (finding 3)', () => {
  // the last two: what the rollback lists below a link, and with none ([]: it finished and listed nothing). What stays on
  // disk is the same; below a link a temporary folder that stays is listed. SKILL.md's folder was never marked placed, so the
  // apply never reached its write, and nothing is said of it (issue #246)
  const TEMP = `${A}/.izzy-tmp: it is a temporary folder of the apply, and it couldn't be removed; delete it once it is empty${LEFT}`;
  const NEVER = `.claude/skills: izzy-ds never placed it there${LEFT}`;
  const STATES: [string, When, boolean, (dir: string) => void, string[], string[]][] = [
    ['before the identity is saved', makingFolder, true, () => {}, [], []],
    ["before the identity is saved, a team's file put in the folder", makingFolder, true, (dir) => writeFileSync(at(`${dir}/${readdirSync(at(dir))[0]}/team.md`), TEAM), [TEMP], [TEMP]],
    ['after it, before the folder is in its place', placingFolder, false, () => {}, [], []],
    ['after it is in its place, before that is saved', placingFolder, true, () => {}, [], []],
    ['the same, on a file system with no birth time', placingFolder, true, () => editRecord((r) => (r.segments['.claude/skills'] = { ...r.segments['.claude/skills'], birth: '0' })), [], []],
    ["the same, a team's folder in its place", placingFolder, true, (dir) => (renameSync(at(`${dir}/skills`), at('tools/away')), mkdirSync(at(`${dir}/skills`))), [NEVER], [NEVER]],
  ];

  it.each(STATES)('%s', async (_, when, after, then, linked, unlinked) => {
    const left: string[][] = [];
    for (const dir of [A, '.claude']) {
      if (dir === '.claude') {
        unlinkSync(at('.claude'));
        mkdirSync(at('.claude'));
        rmSync(at('tools/away'), { recursive: true, force: true });
      }
      const p = await planned(f, draft('update', [CREATE]));
      await stopped(p, when, after);
      then(dir);
      const said = await caught(rollbackPending(f.root, f.env));
      expect((await loadJournal(f.root)).pending).toBeNull();
      const plain = (text: string) => text.replaceAll(/\.izzy-tmp-[0-9a-f]{16}/g, '.izzy-tmp').replace(/^\.claude\/\.izzy-tmp:/, `${A}/.izzy-tmp:`); // the two plans' names differ, and so does the place
      const lists = dir === A ? linked : unlinked;
      if (lists.length === 0) expect(said).toEqual([]); // no file restored either
      else expect({ lists: entries(said).map(plain), restored: (said as ApplyError).restored }).toEqual({ lists, restored: [] });
      left.push(Object.keys(tree(dir)).map((rel) => plain(rel.slice(dir.length))));
    }
    expect(left[0]).toEqual(left[1]);
  });
});

describe('a file the apply created that is not there, the link where it was (issue #246)', () => {
  const NO_BIRTH = () => editRecord((r) => (r.segments['.claude/skills'] = { ...r.segments['.claude/skills'], birth: '0' })); // test input: a file system that keeps no birth time

  it('through the CLI: a rollback that kept nothing says so, and exits 0', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, placingFolder, true);
    NO_BIRTH();
    expect(await cli()).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
    expect(tree(A)).toEqual({});
  });

  it.each([
    ['is gone', () => renameSync(at(MADE[1]!), at('tools/away')), `its folder ${MADE[1]} is gone`],
    ['is another one', () => (renameSync(at(MADE[1]!), at('tools/away')), mkdirSync(at(MADE[1]!))), "its folder .claude/skills/izzy-ds isn't the one the apply created"],
  ])('written, and the folder the apply made for it %s since: the file may have gone with it, so it is listed', async (_, then, why) => {
    const p = await written();
    then();
    const { said, kept } = await rolledBack(p);
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain(`${SKILL}: ${why}`);
    expect(readFileSync(at('tools/away/SKILL.md'), 'utf8')).toBe(NEW);
  });

  it('an apply whose command renames the first folder and fails: its own rollback could not take the file back, so --rollback still lists it', async () => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (renameSync(at(A), at('tools/copy-c')), mkdirSync(at(A)), 1));
    const said = messageOf(await caught(applyPlan(f.root, applyOpts(f, p, { runner }))));
    expect(said).toContain(`couldn't restore ${SKILL}: its folder ${MADE[0]} is gone`);
    expect((await rolledBack(p, undefined, [])).kept).toEqual([SKILL]);
    expect(readFileSync(at('tools/copy-c/skills/izzy-ds/SKILL.md'), 'utf8')).toBe(NEW);
  });

  // the apply's own rollback deletes SKILL.md and its folders, and can't finish: the command put another folder in the place of `other`
  const OTHERS = '.claude/other/c.md';
  const unfinished = async () => {
    const p = await planned(f, draft('update', [CREATE, { ...CREATE, path: OTHERS } as ApplyStep, INSTALL], { packageManager: 'npm' }));
    const swap = () => (renameSync(at(`${A}/other`), at('tools/away')), mkdirSync(at(`${A}/other`)), 1);
    return { p, run: () => applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(swap).runner })) };
  };
  const OTHER_LINES = [`.claude/other: it isn't the folder the apply created${LEFT}`];
  const later = async (p: Plan) => {
    const paths = [{ path: SKILL, place: FILE, begin: null }, { path: OTHERS, place: `${A}/other/c.md`, begin: null }];
    const { said, kept } = await rollsBackByTheRule(f, p, paths, () => rollbackPending(f.root, f.env), [...MADE, `${A}/other`]);
    return { kept, folders: messageOf(said).split(/\. (?=\.claude\/)/).filter((l) => /^\.claude\/(other|skills)(\/izzy-ds)?: /.test(l)).map((l) => l.replace(/\.$/, '')) };
  };

  it.each([
    ['nothing in their place', () => {}, `its folder ${MADE[1]} is gone`],
    ["the team's own in their place", () => mkdirSync(at(MADE[1]!), { recursive: true }), "its folder .claude/skills/izzy-ds isn't the one the apply created"],
  ])("an apply whose command moves the file's folder away and fails: its own rollback removes the empty folder above it, and --rollback still lists the file, %s", async (_, then, why) => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (renameSync(at(MADE[1]!), at('tools/away')), 1));
    const said = messageOf(await caught(applyPlan(f.root, applyOpts(f, p, { runner }))));
    expect(said).toContain(`couldn't restore ${SKILL}: its folder ${MADE[1]} is gone`);
    expect(tree(A)).toEqual({});
    then();
    const later = await rolledBack(p);
    expect(later.kept).toEqual([SKILL]);
    expect(messageOf(later.said)).toContain(`${SKILL}: ${why}`);
    expect(readFileSync(at('tools/away/SKILL.md'), 'utf8')).toBe(NEW);
  });

  const makingInner: When = (op, args) => op === 'mkdir' && path.basename(args[0]!).startsWith('.izzy-tmp-') && path.basename(path.dirname(args[0]!)) === 'skills';
  it.each([
    ['the folder inside it was put in its place', placingInner],
    ['the folder inside it was made', makingInner],
  ])('never written, stopped before %s, and the first folder deleted since: nothing is said', async (_, when) => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, when, false);
    expect(Object.keys(tree(A))[0]).toBe(MADE[0]);
    rmSync(at(MADE[0]!), { recursive: true });
    expect((await rolledBack(p)).said).toEqual([]);
  });

  /** The link by both its spellings: one entry on a disk that folds case, and a second link where it tells them apart. */
  const spellTwoWays = () => existsSync(at('.Claude')) || linkTo(A, '.Claude');
  // two paths of the plan, stopped right after the write of `last`; then their folder is moved away
  const spelled = async (paths: readonly string[], last: string) => {
    const p = await planned(f, draft('update', paths.map((rel) => ({ ...CREATE, path: rel }) as ApplyStep)));
    await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === last, true);
    renameSync(at(`${A}/skills`), at('tools/away'));
    return messageOf(await caught(rollbackPending(f.root, f.env)));
  };
  it('written into a folder made for a path that spells the link another way, and gone since: listed too', async () => {
    spellTwoWays();
    const said = await spelled(['.claude/skills/a.md', '.Claude/skills/b.md'], 'b.md');
    expect(readdirSync(at('tools/away')).sort()).toEqual(['a.md', 'b.md']);
    for (const rel of ['.claude/skills/a.md', '.Claude/skills/b.md']) expect(said).toContain(`${rel}: its folder ${A}/skills is gone`);
  });

  it('never written, and only a folder with another spelling was made, for another file: nothing is said', async () => {
    const said = await spelled(['.claude/skills/a.md', '.claude/Skills/b.md'], 'a.md');
    expect(said).toContain(`.claude/skills/a.md: its folder ${A}/skills is gone`);
    expect(said).not.toContain('b.md');
  });

  it('deleted by the apply\'s own rollback, which could not finish: the later --rollback says nothing of it', async () => {
    const { p, run } = await unfinished();
    expect(messageOf(await caught(run()))).toContain(`it restored ${SKILL} but couldn't restore ${OTHERS}: `);
    expect(Object.keys(tree(A))).toEqual([`${A}/other`]);
    expect(await later(p)).toEqual({ kept: [OTHERS], folders: OTHER_LINES });
  });

  it("the same, the team's file in one of the folders: the apply's own rollback left that one, and it is still known for the apply's", async () => {
    const p = await planned(f, draft('update', [CREATE, { ...CREATE, path: OTHERS } as ApplyStep, INSTALL], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (writeFileSync(at(`${MADE[0]}/team.md`), TEAM), renameSync(at(`${A}/other`), at('tools/away')), mkdirSync(at(`${A}/other`)), 1));
    await caught(applyPlan(f.root, applyOpts(f, p, { runner })));
    expect(Object.keys(tree(A))).toEqual([`${A}/other`, MADE[0], `${MADE[0]}/team.md`]);
    expect((await later(p)).folders).toEqual(OTHER_LINES);
  });

  it.for([
    ['.claude/skills/a.md', '.Claude/skills/b.md'],
    ['.Claude/skills/a.md', '.claude/skills/b.md'],
  ])('the same, one folder made for %s and %s, which spell the link two ways: nothing is said of either', async ([first, second]) => {
    spellTwoWays();
    const p = await planned(f, draft('update', [...[first!, second!, OTHERS].map((rel) => ({ ...CREATE, path: rel }) as ApplyStep), INSTALL], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (renameSync(at(`${A}/other`), at('tools/away')), mkdirSync(at(`${A}/other`)), 1));
    await caught(applyPlan(f.root, applyOpts(f, p, { runner })));
    expect(Object.keys(tree(A))).toEqual([`${A}/other`]);
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(`${OTHERS}: `);
    expect(said).not.toMatch(/skills/);
  });

  it('the same, a folder made in the place of the deleted one since: izzy-ds has no record of making that one', async () => {
    const { p, run } = await unfinished();
    await caught(run());
    mkdirSync(at(MADE[0]!));
    expect(await later(p)).toEqual({ kept: [OTHERS], folders: [...OTHER_LINES, `.claude/skills: it wasn't there when the apply began, and izzy-ds has no record of making it${LEFT}`] });
    expect(existsSync(at(MADE[0]!))).toBe(true);
  });

  it.each([
    ['before', false],
    ['after', true],
  ])('the same, killed right %s the record without those folders is saved: nothing is said of SKILL.md either way (issue #256)', async (_, after) => {
    const { p, run } = await unfinished();
    const dir = path.dirname(pendingRecordPath(f.env));
    const record = path.join(path.basename(dir), path.basename(pendingRecordPath(f.env)));
    // the first save of the record once the first rollback removed both folders: its rename into place, not the one before it in
    // the lock folder
    const saving: When = (op, args) => op === 'rename' && args[1]!.endsWith(`${path.sep}${record}`) && !existsSync(at(MADE[0]!)) && existsSync(at('tools/away'));
    expect((await stopAt([f.root, dir].flatMap((d) => [d, realpathSync.native(d)]), { n: 1, after }, run, saving)).stopped).toBe(true);
    expect((await later(p)).kept).toEqual([OTHERS]);
  });

  // issue #256: the rollback deletes SKILL.md, begins to remove the folders, and is killed
  const removing = (dir: string): When => (op, args) => op === 'rmdir' && args[0]!.endsWith(path.join(...dir.split('/')));
  const killedRollback = async (when: When, after: boolean, n = 1, run: () => Promise<unknown> = () => rollbackPending(f.root, f.env)) => {
    const state = path.dirname(pendingRecordPath(f.env));
    expect((await stopAt([f.root, state].flatMap((d) => [d, realpathSync.native(d)]), { n, after }, run, when)).stopped).toBe(true);
  };
  it.each([
    ['before it removed the first folder', removing(MADE[1]!), false],
    ['after it removed the first folder', removing(MADE[1]!), true],
    ['after it removed both', removing(MADE[0]!), true],
  ])('deleted by a rollback that was killed %s: the next one says nothing of it, and exits 0', async (_, when, after) => {
    await written();
    await killedRollback(when, after);
    expect(existsSync(at(FILE))).toBe(false);
    expect(await cli()).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
    expect(tree(A)).toEqual({});
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  // a folder that went with its file keeps the file's line, so the one above it, which the rollback removes, may not be marked
  it("the file's folder moved away with it, and the rollback killed after it removed the empty folder above: the next one still lists the file", async () => {
    const p = await written();
    renameSync(at(MADE[1]!), at('tools/away'));
    await killedRollback(removing(MADE[0]!), true);
    expect(tree(A)).toEqual({});
    expect((await rolledBack(p)).kept).toEqual([SKILL]);
    expect(readFileSync(at('tools/away/SKILL.md'), 'utf8')).toBe(NEW);
  });

  // review 1 of #282, finding 1: somebody moves the folder while the rollback works on the file in it
  /** `run`, with the folder of SKILL.md moved away right before the first call of `op` on the file, or right `after` it. */
  const movedAt = async <T>(op: 'open' | 'unlink', run: () => Promise<T>, after = false): Promise<T> => {
    const fsp = promises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const real = fsp[op]!;
    let moved = false;
    fsp[op] = async (...args) => {
      if (!moved && String(args[0]).endsWith(path.join(...FILE.split('/')))) {
        moved = true;
        const result = after ? await real(...args) : undefined;
        renameSync(at(MADE[1]!), at('tools/away'));
        if (after) return result;
      }
      return real(...args);
    };
    syncBuiltinESMExports();
    try {
      return await run();
    } finally {
      fsp[op] = real;
      syncBuiltinESMExports();
      expect(moved).toBe(true);
    }
  };
  it.each(['open', 'unlink'] as const)("the file's folder moved away right before the rollback's %s of the file: it is listed, by that rollback and, once that one was killed after it removed the folder above, by the next", async (op) => {
    await written();
    expect(entries(await movedAt(op, () => caught(rollbackPending(f.root, f.env))))).toEqual([SKILL]);
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(readFileSync(at('tools/away/SKILL.md'), 'utf8')).toBe(NEW);
    rmSync(at('tools/away'), { recursive: true });
    const again = await written();
    await movedAt(op, () => killedRollback(removing(MADE[0]!), true));
    expect(tree(A)).toEqual({});
    expect((await rolledBack(again)).kept).toEqual([SKILL]);
  });

  // Windows moves no folder that holds an open file
  it.skipIf(process.platform === 'win32')("the file's folder moved away right after the rollback opened the file, before the delete looks for it: listed", async () => {
    await written();
    expect(entries(await movedAt('open', () => caught(rollbackPending(f.root, f.env)), true))).toEqual([SKILL]);
    expect(readFileSync(at('tools/away/SKILL.md'), 'utf8')).toBe(NEW);
  });

  it.skipIf(process.platform === 'win32')("the team's own change in the file, its folder moved away right after the rollback opened it: listed once", async () => {
    await written();
    writeFileSync(at(FILE), TEAM);
    expect(messageOf(await movedAt('open', () => caught(rollbackPending(f.root, f.env)), true)).split(`${SKILL}: `)).toHaveLength(2);
  });

  // review 2 of #282, finding 1: the folder is away for that call alone, and back when the rollback looks at it again
  /** `run`, with `from` moved away right before the first call of `op` on `file`, and back right after that call. */
  const awayFor = async <T>(op: 'open' | 'unlink', file: string, from: string, run: () => Promise<T>): Promise<T> => {
    const fsp = promises as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const real = fsp[op]!;
    let moved = false;
    fsp[op] = async (...args) => {
      if (moved || !String(args[0]).endsWith(path.join(...file.split('/')))) return real(...args);
      moved = true;
      renameSync(at(from), at('tools/away'));
      try {
        return await real(...args);
      } finally {
        renameSync(at('tools/away'), at(from));
      }
    };
    syncBuiltinESMExports();
    try {
      return await run();
    } finally {
      fsp[op] = real;
      syncBuiltinESMExports();
      expect(moved).toBe(true);
    }
  };
  const BACK = "it was missing when izzy-ds came to delete it, and is there now";
  it.each(['open', 'unlink'] as const)("the file's folder away for the rollback's %s of the file alone: the file stays, and is listed", async (op) => {
    const p = await written();
    const { said, kept } = await rolledBack(p, () => awayFor(op, FILE, MADE[1]!, () => rollbackPending(f.root, f.env)));
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain(`${SKILL}: ${BACK}; izzy-ds left it as it is${toUndo(FILE)}`);
    expect(tree(A)[FILE]).toBe(NEW);
  });

  it("the file's folder moved away right before the rollback's unlink, and the team's own with a file of that name in its place after it: listed once", async () => {
    await written();
    const real = promises.unlink;
    promises.unlink = (async (file: string) => {
      if (!file.endsWith(path.join(...FILE.split('/')))) return real(file);
      renameSync(at(MADE[1]!), at('tools/away'));
      return real(file).finally(() => {
        mkdirSync(at(MADE[1]!));
        writeFileSync(at(FILE), TEAM);
      });
    }) as typeof real;
    syncBuiltinESMExports();
    try {
      const said = messageOf(await caught(rollbackPending(f.root, f.env)));
      expect(said).toContain(`${SKILL}: its folder .claude/skills/izzy-ds isn't the one the apply created`);
      expect(said.split(`${SKILL}: `)).toHaveLength(2);
    } finally {
      promises.unlink = real;
      syncBuiltinESMExports();
    }
    expect(readFileSync(at(FILE), 'utf8')).toBe(TEAM);
  });

  it("the same in the apply's own rollback: it doesn't finish, and the next one deletes the file", async () => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const said = messageOf(await awayFor('unlink', FILE, MADE[1]!, () => caught(applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(() => 1).runner })))));
    expect(said).toContain(`${SKILL}: ${BACK}`);
    expect(tree(A)[FILE]).toBe(NEW);
    expect((await rolledBack(p)).said).toEqual([SKILL]);
    expect(tree(A)).toEqual({});
  });

  it('the same with no link on the path', async () => {
    const plain = 'docs/kit/a.md';
    const p = await planned(f, draft('update', [{ ...CREATE, path: plain } as ApplyStep]));
    await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === 'a.md', true);
    expect(messageOf(await awayFor('unlink', plain, 'docs/kit', () => caught(rollbackPending(f.root, f.env))))).toContain(`${plain}: ${BACK}; izzy-ds left it as it is.`);
    expect(readFileSync(at(plain), 'utf8')).toBe(NEW);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("the file's folder closed to izzy-ds right after the rollback's delete found nothing there: the file is listed", async () => {
    await written();
    const real = promises.unlink;
    promises.unlink = (async (file: string) => {
      if (!file.endsWith(path.join(...FILE.split('/')))) return real(file);
      rmSync(file);
      return real(file).finally(() => chmodSync(at(MADE[1]!), 0o600));
    }) as typeof real;
    syncBuiltinESMExports();
    try {
      expect(messageOf(await caught(rollbackPending(f.root, f.env)))).toContain(`${SKILL}: it was missing when izzy-ds came to delete it, and izzy-ds can't look there now (EACCES); izzy-ds left it as it is`);
    } finally {
      promises.unlink = real;
      syncBuiltinESMExports();
      if (existsSync(at(MADE[1]!))) chmodSync(at(MADE[1]!), 0o755);
    }
  });

  it('a file somebody else deleted right before the rollback would: it is not said to be restored', async () => {
    const p = await written();
    const real = promises.unlink;
    promises.unlink = (async (file: string) => (file.endsWith(path.join(...FILE.split('/'))) && rmSync(file), real(file))) as typeof promises.unlink;
    syncBuiltinESMExports();
    try {
      expect((await rolledBack(p)).said).toEqual([]);
    } finally {
      promises.unlink = real;
      syncBuiltinESMExports();
    }
    expect(tree(A)).toEqual({});
  });

  it("the folder above marked as going, and the file's own recorded as placed and gone: the file is listed", async () => {
    const p = await written();
    renameSync(at(MADE[1]!), at('tools/away'));
    editRecord((r) => (r.segments['.claude/skills'] = { ...r.segments['.claude/skills'], placed: false }));
    const { said, kept } = await rolledBack(p);
    expect(kept).toEqual([SKILL]);
    expect(messageOf(said)).toContain(`${SKILL}: its folder ${MADE[1]} is gone`);
  });

  it("the same, moved by the apply's command, and its own rollback killed there", async () => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (renameSync(at(MADE[1]!), at('tools/away')), 1));
    await killedRollback(removing(MADE[0]!), true, 1, () => applyPlan(f.root, applyOpts(f, p, { runner })));
    expect(tree(A)).toEqual({});
    expect((await rolledBack(p)).kept).toEqual([SKILL]);
  });

  // the folder they share is marked too: the moved file keeps its line through its own folder
  it.each([
    ['.claude/skills/a/x.md', '.claude/skills/b/y.md'],
    ['.claude/skills/a/x.md', '.Claude/skills/b/y.md'],
    ['.Claude/skills/a/x.md', '.claude/skills/b/y.md'],
    ['.claude/skills/x.md', '.claude/skills/b/y.md'],
    ['.claude/skills/x.md', '.Claude/skills/b/y.md'],
    ['.Claude/skills/x.md', '.claude/skills/b/y.md'],
  ])('%s and %s, the second moved away with its folder: killed after the sweep, the next rollback lists that one alone', async (here, gone) => {
    spellTwoWays();
    const p = await planned(f, draft('update', [here, gone].map((rel) => ({ ...CREATE, path: rel }) as ApplyStep)));
    await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === 'y.md', true);
    renameSync(at(`${A}/skills/b`), at('tools/away'));
    await killedRollback(removing(MADE[0]!), true);
    expect(tree(A)).toEqual({});
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(`${gone}: its folder ${A}/skills/b is gone`);
    expect(said).not.toContain('x.md');
  });

  it("the team's change in a file directly in a folder another one was deleted from: listed, wherever the sweep is killed", async () => {
    const shared = '.claude/skills/a.md';
    const state = path.dirname(pendingRecordPath(f.env));
    const record = path.join(path.basename(state), path.basename(pendingRecordPath(f.env)));
    // each folder of the sweep, and each save of the record from the first one after SKILL.md went
    const sweeping: When = (op, args) => (op === 'rmdir' && args[0]!.includes('copy-a')) || (op === 'rename' && args[1]!.endsWith(`${path.sep}${record}`) && !existsSync(at(FILE)));
    let points = 0;
    for (const after of [false, true]) {
      for (let n = 1; ; n++) {
        rmSync(at(`${A}/skills`), { recursive: true, force: true });
        const p = await planned(f, draft('update', [{ ...CREATE, path: shared } as ApplyStep, CREATE]));
        await stopped(p, renaming(p), true);
        writeFileSync(at(`${A}/skills/a.md`), TEAM);
        const { stopped: killed } = await stopAt([f.root, state].flatMap((d) => [d, realpathSync.native(d)]), { n, after }, () => rollbackPending(f.root, f.env), sweeping);
        if (!killed) break;
        points += 1;
        const said = messageOf(await caught(rollbackPending(f.root, f.env)));
        expect(said).toContain(`${shared}: changed since the apply stopped`);
        expect(said).not.toContain('SKILL.md');
        expect(readFileSync(at(`${A}/skills/a.md`), 'utf8')).toBe(TEAM);
      }
    }
    expect(points).toBeGreaterThan(4);
  }, limit(60_000)); // a whole apply and two rollbacks a point: under 3 s alone, over 5 on a busy machine

  it("the file's folder moved by the apply's command, its own rollback killed before it removed the folder above, and the first put back: the next rollback deletes the file", async () => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (renameSync(at(MADE[1]!), at('tools/away')), 1));
    await killedRollback(removing(MADE[0]!), false, 1, () => applyPlan(f.root, applyOpts(f, p, { runner })));
    renameSync(at('tools/away'), at(MADE[1]!));
    expect(tree(A)[FILE]).toBe(NEW);
    expect((await caught(rollbackPending(f.root, f.env)))).toEqual([SKILL]);
    expect(tree(A)).toEqual({});
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("the file's folder closed to izzy-ds, the rollback killed as it tries to remove it, then moved away: the next one still lists the file", async () => {
    const p = await written();
    chmodSync(at(MADE[1]!), 0o000);
    await killedRollback(removing(MADE[1]!), false);
    chmodSync(at(MADE[1]!), 0o755);
    renameSync(at(MADE[1]!), at('tools/away'));
    expect((await rolledBack(p)).kept).toEqual([SKILL]);
  });

  /** Test input: every file system reads as one that keeps no birth time. Returns the undo. */
  const noBirthTimes = (): (() => void) => {
    const real = promises.lstat as (...args: unknown[]) => Promise<{ birthtimeNs?: bigint }>;
    promises.lstat = (async (...args: unknown[]) => {
      const st = await real(...args);
      if (st.birthtimeNs !== undefined) st.birthtimeNs = 0n;
      return st;
    }) as typeof promises.lstat;
    syncBuiltinESMExports();
    return () => {
      promises.lstat = real as unknown as typeof promises.lstat;
      syncBuiltinESMExports();
    };
  };

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("a folder that can not be read and holds the team's file, on a file system with no birth time, the rollback killed as it tries to remove it: still known for the apply's", async () => {
    const undoBirth = noBirthTimes();
    try {
      await written();
      writeFileSync(at(`${MADE[1]}/team.md`), TEAM);
      chmodSync(at(MADE[1]!), 0o300);
      await killedRollback(removing(MADE[1]!), false);
      const said = messageOf(await caught(rollbackPending(f.root, f.env)));
      expect(said).toContain(`.claude/skills/izzy-ds: the apply made it in ${MADE[1]}, and it can't be read (EACCES)`);
      expect(said).not.toContain('never placed');
    } finally {
      chmodSync(at(MADE[1]!), 0o755);
      undoBirth();
    }
  });

  it("a folder izzy-ds can not tell for its own (no birth time) that holds the team's file, the rollback killed after it removed the one inside: it stays, unsaid as before", async () => {
    await written();
    NO_BIRTH();
    writeFileSync(at(`${MADE[0]}/team.md`), TEAM);
    await killedRollback(removing(MADE[1]!), true);
    NO_BIRTH(); // whatever the killed one read of it here
    expect(await cli()).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
    expect(tree(A)).toEqual({ [MADE[0]!]: null, [`${MADE[0]}/team.md`]: TEAM });
  });

  it("the same, one that holds the team's own empty folder in the place of one the apply never put there: each is named for what it is", async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, placingInner, false);
    NO_BIRTH();
    mkdirSync(at(MADE[1]!));
    await killedRollback(removing(MADE[0]!), false);
    NO_BIRTH();
    expect(entries((await cli()).said)).toEqual([`.claude/skills/izzy-ds: izzy-ds never placed it there${LEFT}`, holds('skills')]);
  });

  it('a plan that also makes a folder with no link on its path, killed after it removed them all: nothing is said', async () => {
    const p = await planned(f, draft('update', [{ ...CREATE, path: 'docs/new/a.md' } as ApplyStep, CREATE]));
    await stopped(p, renaming(p), true);
    await killedRollback(removing(MADE[0]!), true);
    expect(await cli()).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
    expect(existsSync(at('docs'))).toBe(false);
  });

  it('the record is saved once more for it, and not when no folder below a link is to go', async () => {
    const state = path.dirname(pendingRecordPath(f.env));
    const record = path.join(path.basename(state), path.basename(pendingRecordPath(f.env)));
    const saving: When = (op, args) => op === 'rename' && args[1]!.endsWith(`${path.sep}${record}`); // into place, not the one before it in the lock folder
    const saves = async (file: string) => {
      const p = await planned(f, draft('update', [{ ...CREATE, path: file } as ApplyStep]));
      await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === path.basename(file), true);
      const { ops } = await stopAt([state, realpathSync.native(state)], null, () => rollbackPending(f.root, f.env), saving);
      return ops;
    };
    const plain = await saves('docs/new/a.md');
    expect(plain).toBeGreaterThan(1);
    expect(await saves(SKILL)).toBe(plain + 1);
  });

  it.each([
    ['its birth time tells that the apply made it', () => {}],
    ['with no birth time', () => editRecord((r) => (r.segments['.claude/skills/izzy-ds'] = { ...r.segments['.claude/skills/izzy-ds'], birth: '0' }))],
  ])('a file deleted from a folder that holds one the apply had just put in its place, %s, and the rollback killed after it removed both: nothing is said', async (_, then) => {
    const p = await planned(f, draft('update', [{ ...CREATE, path: '.claude/skills/a.md' } as ApplyStep, CREATE]));
    await stopped(p, placingInner, true);
    then();
    await killedRollback(removing(MADE[0]!), true);
    expect(await cli()).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
  });

  // review 2 of #282, finding 6: marked, and so quiet after a kill, only where a birth time tells the folder apart
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([
    ['on this file system', () => () => {}],
    ['on a file system with no birth time', noBirthTimes],
  ])('a folder that can not be read, though files in it can be deleted, %s: after a kill the file is listed only where there is no birth time', async (_, as) => {
    const undoBirth = as();
    try {
      const births = (await promises.lstat(at(A), { bigint: true })).birthtimeNs !== 0n; // as the apply itself tells
      const p = await planned(f, draft('update', [CREATE, { ...CREATE, path: OTHERS } as ApplyStep]));
      await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === 'c.md', true);
      chmodSync(at(`${A}/other`), 0o300);
      await killedRollback((op, args) => op === 'rmdir' && args[0]!.startsWith(realpathSync.native(at(A))), true, 3);
      expect(tree(A)).toEqual({});
      const { code, said } = await cli();
      if (births) return expect({ code, said }).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
      expect(code).toBe(2);
      expect(said).toContain(`${OTHERS}: its folder ${A}/other is gone`);
      expect(said).not.toContain(SKILL);
    } finally {
      undoBirth();
    }
  });

  it('a folder whose birth time moved back since the apply made it (APFS, with an older mtime), the rollback killed before it removed it: the next one removes it', async () => {
    await written();
    // the same difference as after a `touch -t`, on every file system: the recorded birth time is the later one
    editRecord((r) => {
      for (const s of Object.values(r.segments) as { birth: string; placed?: boolean }[]) if (s.placed === true && s.birth !== '0') s.birth = String(BigInt(s.birth) + 1_000_000_000n);
    });
    await killedRollback(removing(MADE[1]!), false);
    expect(Object.keys(tree(A))).toEqual(MADE);
    expect(await cli()).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
    expect(tree(A)).toEqual({});
  });

  it.each([1, 2])('the record saved before the folders go, and its lock not released at once (%i failures): the rollback finishes', async (times) => {
    undo(); // this process is alive, so a lock it left behind is waited for
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const real = promises.rename;
    let refused = 0;
    promises.rename = (async (from: string, to: string) => {
      if (!to.endsWith('-released') || !path.basename(from).startsWith(path.basename(pendingRecordPath(f.env))) || existsSync(at(FILE)) || !existsSync(at(MADE[1]!)) || refused >= times) return real(from, to);
      refused += 1;
      throw Object.assign(new Error('EIO'), { code: 'EIO' });
    }) as typeof promises.rename;
    syncBuiltinESMExports();
    try {
      expect(messageOf(await caught(applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(() => 1).runner }))))).toContain(`the plan was rolled back (restored ${SKILL})`);
    } finally {
      promises.rename = real;
      syncBuiltinESMExports();
    }
    expect(refused).toBe(times);
    expect(tree(A)).toEqual({});
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('the record that can not be saved before the folders go: the rollback removes them all the same, and finishes', async () => {
    const p = await written();
    const real = promises.rename;
    let refused = 0;
    promises.rename = (async (from: string, to: string) => {
      if (path.basename(to) !== path.basename(pendingRecordPath(f.env)) || existsSync(at(FILE)) || refused > 0) return real(from, to);
      refused += 1;
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    }) as typeof promises.rename;
    syncBuiltinESMExports();
    try {
      expect((await rolledBack(p)).said).toEqual([SKILL]);
    } finally {
      promises.rename = real;
      syncBuiltinESMExports();
    }
    expect(refused).toBe(1);
    expect(tree(A)).toEqual({});
  });

  // root may write anywhere, and Windows keeps no such mode
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("a folder the apply's own rollback could not remove is still known for the apply's", async () => {
    const rel = '.claude/skills/a.md';
    const p = await planned(f, draft('update', [{ ...CREATE, path: rel } as ApplyStep, INSTALL], { packageManager: 'npm' }));
    const said = messageOf(await caught(applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(() => (chmodSync(at(A), 0o555), 1)).runner }))));
    chmodSync(at(A), 0o755);
    expect(said).toContain(`.claude/skills: the apply made it in ${MADE[0]}, and it couldn't be removed`);
    renameSync(at(MADE[0]!), at('tools/away'));
    mkdirSync(at(MADE[0]!));
    expect(messageOf(await caught(rollbackPending(f.root, f.env)))).toContain(".claude/skills: it isn't the folder the apply created");
  });

  it('written, and deleted since from the same folder: nothing is said', async () => {
    const p = await written();
    unlinkSync(at(FILE));
    expect((await rolledBack(p)).said).toEqual([]);
    expect(tree(A)).toEqual({});
  });

  it.each([
    ['another folder in its place', () => (renameSync(at(MADE[1]!), at('tools/away')), mkdirSync(at(MADE[1]!)))],
    ['a folder izzy-ds can not tell for its own', () => editRecord((r) => (r.segments['.claude/skills/izzy-ds'] = { ...r.segments['.claude/skills/izzy-ds'], placed: false, birth: '0' }))],
  ])('one that is there, in %s, is kept and listed as before', async (_, then) => {
    const p = await written();
    then();
    writeFileSync(at(FILE), NEW);
    expect(entries((await rolledBack(p)).said)[0]).toBe(SKILL);
    expect(readFileSync(at(FILE), 'utf8')).toBe(NEW);
  });

  // the record holds the identity of the folder a file is in when that folder was there before the apply
  it.each([
    ['the same: nothing is said', () => unlinkSync(at(`${A}/docs/x.md`)), null],
    ['another one now: the file may be in the first, so it is listed', () => (renameSync(at(`${A}/docs`), at('tools/away')), mkdirSync(at(`${A}/docs`))), "isn't the one that was there when the apply began"],
    ['gone: listed too', () => renameSync(at(`${A}/docs`), at('tools/away')), 'is gone'],
  ])('written into a folder that was there before the apply, %s', async (_, then, why) => {
    mkdirSync(at(`${A}/docs`));
    const p = await planned(f, draft('update', [{ kind: 'create', path: '.claude/docs/x.md', contents: NEW, owner: 'kit' }]));
    await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === 'x.md', true);
    then();
    const { said, kept } = await rollsBackByTheRule(f, p, [{ path: '.claude/docs/x.md', place: `${A}/docs/x.md`, begin: null }], () => rollbackPending(f.root, f.env));
    expect(kept).toEqual(why === null ? [] : ['.claude/docs/x.md']);
    if (why === null) expect(said).toEqual([]);
    else expect(messageOf(said)).toContain(`its folder ${A}/docs ${why}`);
  });

  it.skipIf(process.platform === 'win32').each([
    ['a link that leads nowhere at its name', () => symlinkSync('nowhere', at(FILE))],
    ...(process.getuid?.() === 0 ? [] : [['its folder closed to izzy-ds, so that it can not tell', () => chmodSync(at(MADE[1]!), 0o000)] as [string, () => void]]), // root may look anywhere
  ])("never written, the team's folders in their place, %s: listed as before", async (_, then) => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, placingFolder, true);
    renameSync(at(MADE[0]!), at('tools/away'));
    mkdirSync(at(MADE[1]!), { recursive: true });
    then();
    const said = await caught(rollbackPending(f.root, f.env));
    chmodSync(at(MADE[1]!), 0o755);
    expect(messageOf(said)).toContain(`${SKILL}: its folder .claude/skills isn't one izzy-ds placed there`);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('one that was there before the apply, and was deleted since: listed, with its copy', async () => {
    await writeRepoFile(f.root, FILE, OLD);
    const m = await loadManifest(f.root);
    await saveManifest(f.root, { ...m, files: { ...m.files, [SKILL]: { digest: sha256(OLD), source: null } } });
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), true);
    unlinkSync(at(FILE));
    const said = await caught(rollbackPending(f.root, f.env));
    expect(messageOf(said)).toContain(`${SKILL}: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${backupPath(p.digest, SKILL)}`);
    expect(readFileSync(at(backupPath(p.digest, SKILL)), 'utf8')).toBe(OLD);
  });
});

// root may look anywhere, and Windows keeps no such mode
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('with no link on the path, a folder that can not be looked into (issue #245)', () => {
  const DIR = '.claude/skills';
  const OTHER: ApplyStep = { kind: 'create', path: 'docs/a.md', contents: NEW, owner: 'kit' };
  const tempAt = (p: Plan) => `${DIR}/izzy-ds/${path.basename(temp(p))}`;
  const maybe = (what: 'file' | 'folder', rel: string) => `${rel}: a temporary ${what} of the apply may be there, and izzy-ds can't look (EACCES); ${what === 'file' ? 'delete it if it is' : CHECK}${LEFT}`;
  const unseen = (rel: string) => `${rel}: the apply made it in ${rel}${NOT_SEEN}`;
  const shutIn = (rel: string) => `${rel}: the apply made it in ${rel}, and it can't be read (EACCES); look into it, and delete it if it is empty${LEFT}`;
  const full = (rel: string) => `${rel}: the apply made it in ${rel}, and it isn't empty; delete it once it is${LEFT}`;
  beforeEach(() => {
    unlinkSync(at('.claude'));
    mkdirSync(at('.claude'));
  });
  /** What `run` said while nobody could look into `dir`; it is over, whatever it kept. */
  const shut = async (dir: string, mode = 0o000, run: () => Promise<unknown> = () => rollbackPending(f.root, f.env)) => {
    chmodSync(at(dir), mode);
    const said = await caught(run()).finally(() => chmodSync(at(dir), 0o755));
    expect((await loadJournal(f.root)).pending).toBeNull();
    return said;
  };
  const listed = (said: unknown) => entries(said).map((e) => (e.startsWith(`${SKILL}: `) ? SKILL : e));

  it('killed before the rename: the temporary file and both folders are named, and the rest is restored', async () => {
    const p = await planned(f, draft('update', [OTHER, CREATE]));
    await stopped(p, renaming(p), false);
    const said = await shut(DIR);
    expect({ lists: listed(said), restored: (said as ApplyError).restored }).toEqual({
      lists: [SKILL, maybe('file', tempAt(p)), unseen(`${DIR}/izzy-ds`), shutIn(DIR)],
      restored: ['docs/a.md'],
    });
    expect(Object.keys(tree('.claude'))).toEqual([DIR, `${DIR}/izzy-ds`, tempAt(p)]);
    expect(existsSync(at('docs'))).toBe(false);
  });

  it('the same through the CLI: it does not say that all is well', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    let code = 0;
    const said = await shut(DIR, 0o000, async () => {
      const r = await cli();
      code = r.code;
      return r.said;
    });
    expect(code).toBe(2);
    expect(listed(said)).toEqual([SKILL, maybe('file', tempAt(p)), unseen(`${DIR}/izzy-ds`), shutIn(DIR)]);
  });

  it('killed while a folder in it had its temporary name: that is named', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, makingFolder, true, 2);
    const inner = `${DIR}/${tempNameFor(p.digest, 'dir', `${DIR}/izzy-ds`)}`;
    expect(listed(await shut(DIR))).toEqual([SKILL, maybe('file', tempAt(p)), maybe('folder', inner), shutIn(DIR)]);
    expect(Object.keys(tree('.claude'))).toEqual([DIR, inner]);
  });

  it('the same with --adopt: no record says whether it made them, and they are named all the same', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    rmSync(pendingRecordPath(f.env));
    const inner = `${DIR}/${tempNameFor(p.digest, 'dir', `${DIR}/izzy-ds`)}`;
    expect(listed(await shut(DIR, 0o000, () => adoptPending(f.root, f.env)))).toEqual([
      SKILL,
      maybe('file', tempAt(p)),
      maybe('folder', inner),
      `${DIR}/izzy-ds: the plan needed it in ${DIR}/izzy-ds, and izzy-ds has no record of making it${NOT_SEEN}`,
      `${DIR}: it wasn't there when the apply began, and izzy-ds has no record of making it; it can't be read (EACCES)${LEFT}`,
    ]);
  });

  it('the inner folder: the one above it is named for what it holds', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    expect(listed(await shut(`${DIR}/izzy-ds`))).toEqual([SKILL, maybe('file', tempAt(p)), shutIn(`${DIR}/izzy-ds`), full(DIR)]);
  });

  it("one that was there before the apply: the folder isn't the apply's, so only what may be in it is named", async () => {
    mkdirSync(at(`${DIR}/izzy-ds`), { recursive: true });
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    expect(listed(await shut(DIR))).toEqual([SKILL, maybe('file', tempAt(p))]);
  });

  it('a file the plan only read there: nothing of the apply can be beside it, and nothing is said', async () => {
    await writeRepoFile(f.root, 'locked/read.md', TEAM);
    const p = await planned(f, draft('update', [OTHER], { reads: ['locked/read.md'] }));
    await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === 'a.md', true);
    expect(await shut('locked')).toEqual(['docs/a.md']);
  });

  it.each([
    ['', () => rollbackPending(f.root, f.env), 'locked'],
    [', below a link', () => rollbackPending(f.root, f.env), '.claude'],
    [', with --adopt', () => (rmSync(pendingRecordPath(f.env)), adoptPending(f.root, f.env)), 'locked'],
  ])('one the plan read and found absent, its folder too%s: no step could make a temporary file or folder there, and none is named', async (_, run, dir) => {
    mkdirSync(at('locked'));
    if (dir === '.claude') {
      rmdirSync(at('.claude'));
      linkTo('locked');
    }
    const p = await planned(f, draft('update', [OTHER], { reads: [`${dir}/gone/read.md`] }));
    await stopped(p, (op, args) => op === 'rename' && path.basename(args[1]!) === 'a.md', true);
    const said = await shut('locked', 0o000, run);
    expect(said instanceof Error ? said.message : '').not.toMatch(/temporary|the plan needed it/);
    expect(existsSync(at('docs'))).toBe(false);
  });

  it('the same, changed by a command of the plan: the rollback writes it back, so its temporary file may be there', async () => {
    await writeRepoFile(f.root, 'locked/read.md', TEAM);
    const p = await planned(f, draft('update', [INSTALL, OTHER], { reads: ['package-lock.json', 'locked/read.md'], packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (writeFileSync(at('locked/read.md'), NEW), 0));
    const when: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'a.md';
    expect((await stopAt([f.root, realpathSync.native(f.root)], { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner })), when)).stopped).toBe(true);
    const said = await shut('locked');
    expect(messageOf(said)).toContain('locked/read.md: ');
    expect(messageOf(said)).toContain(maybe('file', `locked/${tempNameFor(p.digest, 'file', 'locked/read.md')}`));
    expect((said as ApplyError).restored).toEqual(['docs/a.md']);
  });

  it('the same, killed while the rollback wrote it back, and put back by hand since: nothing is left to restore, and the temporary file is still named', async () => {
    await writeRepoFile(f.root, 'locked/read.md', TEAM);
    const p = await planned(f, draft('update', [INSTALL, OTHER], { reads: ['package-lock.json', 'locked/read.md'], packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (writeFileSync(at('locked/read.md'), NEW), 0));
    const scope = [f.root, realpathSync.native(f.root)];
    expect((await stopAt(scope, { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { runner })), (op, args) => op === 'rename' && path.basename(args[1]!) === 'a.md')).stopped).toBe(true);
    const left = `locked/${tempNameFor(p.digest, 'file', 'locked/read.md')}`;
    expect((await stopAt(scope, { n: 1, after: false }, () => rollbackPending(f.root, f.env), (op, args) => op === 'rename' && path.basename(args[0]!) === path.basename(left))).stopped).toBe(true);
    writeFileSync(at('locked/read.md'), TEAM);
    const said = messageOf(await shut('locked', 0o555));
    expect(said).toContain(`${left}: it is a temporary file of the apply, and it couldn't be removed; delete it${LEFT}`);
    expect(said).not.toContain('locked/read.md: ');
  });

  it("a lockfile an install changed, its results never saved, and the apply's own rollback killed while it wrote it back: its temporary file is named", async () => {
    const LOCK = 'web/package-lock.json';
    await writeRepoFile(f.root, 'web/package.json', '{}\n');
    const p = await planned(f, draft('update', [{ ...INSTALL, command: ['npm', '--prefix', 'web', 'install'] } as ApplyStep, OTHER], { packageManager: 'npm', packageDir: 'web' }));
    const began = readFileSync(at(LOCK), 'utf8');
    const now = began.replace(/\n?$/, '\n\n');
    const staging = path.dirname(at(backupPath(p.digest, '.izzy-ds/transaction.json'))); // the results are saved here first
    const { runner } = fakeRunner(() => (writeFileSync(at(LOCK), now), chmodSync(staging, 0o555), 0));
    const when: When = (op, args) => op === 'rename' && args[1]!.split(path.sep).slice(-3).join('/') === `${path.basename(f.root)}/${LOCK}`;
    const run = stopAt([f.root, realpathSync.native(f.root)], { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p, { runner })), when);
    expect((await run.finally(() => chmodSync(staging, 0o755))).stopped).toBe(true);
    const left = `web/${tempNameFor(p.digest, 'file', LOCK)}`;
    expect(tree('web')).toMatchObject({ [left]: began, [LOCK]: now });
    const { transactions } = JSON.parse(readFileSync(pendingRecordPath(f.env), 'utf8')) as { transactions: Record<string, { byStep: object }> };
    expect(Object.values(transactions)[0]!.byStep).not.toHaveProperty([LOCK]);
    const said = await shut('web');
    expect(messageOf(said)).toMatch(/what it couldn't safely undo: web\/package-lock\.json: /);
    expect(messageOf(said)).toContain(`. ${maybe('file', left)}. Delete ${stagingDir(p.digest)} once`);
    expect((said as ApplyError).restored).toEqual([]);
  });

  it("a folder the apply made that can be searched but not read, the team's file in it: named, since what it holds can't be seen", async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    await writeRepoFile(f.root, `${DIR}/izzy-ds/team.md`, TEAM);
    expect(listed(await shut(`${DIR}/izzy-ds`, 0o300))).toEqual([shutIn(`${DIR}/izzy-ds`), full(DIR)]);
    expect(existsSync(at(tempAt(p)))).toBe(false);
  });

  it('a folder the apply made, moved and linked to since: nothing is read through the link', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    renameSync(at(DIR), at('tools/away'));
    linkTo('tools/away', DIR);
    const list = listed(await shut('tools/away/izzy-ds'));
    expect(list.filter((l) => l.includes('EACCES'))).toEqual([]);
    expect(Object.keys(tree('tools/away'))).toEqual(['tools/away/izzy-ds', `tools/away/izzy-ds/${path.basename(temp(p))}`]);
  });

  it('a temporary file that is seen and can not be removed: named, with the folders that hold it', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    const before = tree('.claude');
    expect(listed(await shut(`${DIR}/izzy-ds`, 0o555))).toEqual([`${tempAt(p)}: it is a temporary file of the apply, and it couldn't be removed; delete it${LEFT}`, full(`${DIR}/izzy-ds`), full(DIR)]);
    expect(tree('.claude')).toEqual(before);
  });

  it('a temporary folder: the same', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, makingFolder, true, 2);
    const before = tree('.claude');
    const inner = `${DIR}/${tempNameFor(p.digest, 'dir', `${DIR}/izzy-ds`)}`;
    expect(listed(await shut(DIR, 0o555))).toEqual([`${inner}: it is a temporary folder of the apply, and it couldn't be removed; delete it once it is empty${LEFT}`, full(DIR)]);
    expect(tree('.claude')).toEqual(before);
  });

  it("a folder the apply made that holds a file the team changed: the file's own line is all", async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), true);
    writeFileSync(at(SKILL), TEAM);
    expect(messageOf(await caught(rollbackPending(f.root, f.env)))).not.toContain('the apply made it');
    expect(readFileSync(at(SKILL), 'utf8')).toBe(TEAM);
    expect(p.steps).toHaveLength(1);
  });

  it("nothing to look at, and the team's own file: unsaid", async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, renaming(p), false);
    rmSync(at(`${DIR}/izzy-ds`), { recursive: true });
    await writeRepoFile(f.root, `${DIR}/team.md`, TEAM);
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([]);
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(tree('.claude')).toEqual({ [DIR]: null, [`${DIR}/team.md`]: TEAM });
  });

  it('an apply whose command fails while it is so: its own rollback names them and is not finished; --rollback, once it can look, finishes it', async () => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (chmodSync(at(DIR), 0o000), 1));
    const said = await caught(applyPlan(f.root, applyOpts(f, p, { runner }))).finally(() => chmodSync(at(DIR), 0o755));
    for (const line of [maybe('file', tempAt(p)), unseen(`${DIR}/izzy-ds`), shutIn(DIR)]) expect(messageOf(said)).toContain(line);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([SKILL]);
    expect(tree('.claude')).toEqual({});
  });
});

describe('an apply that makes a folder it had placed anew: a file may have gone with the first one, so a rollback lists it (issues #251 and #299)', () => {
  const WENT = (folder = MADE[1]!) => `copy the apply wrote may have gone with the folder that was at ${folder} earlier in the apply; izzy-ds doesn't know where that folder is now`;
  /** With what is left to do: the file by its path in that folder. */
  const FULL = (folder = MADE[1]!, rel = SKILL) => `${WENT(folder)}. To undo it, find that folder and delete ${rel.replace('.claude', A).slice(folder.length + 1)} in it, if the apply created it`;
  /** The whole line: no advice for the path itself, which the rollback has dealt with. */
  const LINE = (folder = MADE[1]!, rel = SKILL) => `${rel}: a ${FULL(folder, rel)}`;
  /** The rollback's own reason for the path, when the folder is gone as it looks. */
  const GONE = () => `its folder ${MADE[1]} is gone (through the symlink .claude, which leads to ${realpathSync.native(at(A))})`;
  const times = (text: string, part: string) => text.split(part).length - 1;
  const away = (rel = MADE[1]!) => renameSync(at(rel), at('tools/away'));
  const record = () => {
    const all = JSON.parse(readFileSync(pendingRecordPath(f.env), 'utf8')) as { transactions: Record<string, { displaced?: object[]; segments: Record<string, { ino: string; placed?: boolean }> }> };
    return Object.values(all.transactions)[0]!;
  };
  const resume = (p: Plan, over: Parameters<typeof applyOpts>[2] = {}) => applyPlan(f.root, applyOpts(f, p, over));
  const ENTRY = { path: SKILL, why: `a ${FULL()}`, copy: null };
  const over = async () => {
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(existsSync(pendingRecordPath(f.env))).toBe(false); // it held this transaction alone, and goes with it
  };

  /** `--rollback` after a kill, as a user runs it. A lock's takeover that was killed too asks for nothing by hand (issue #300). */
  const STRIDE = process.env.IZZY_KILL_SWEEP === '1' ? 1 : 23;
  const rollbackAfterKill = async (): Promise<unknown> => {
    const said = await caught(rollbackPending(f.root, f.env));
    expect(said instanceof Error ? said.message : '').not.toContain('.takeover');
    return said;
  };

  /** The disk-changing calls of a run, in the repository and in the user's own folder. */
  const scope = () => [f.root, path.dirname(pendingRecordPath(f.env))].flatMap((d) => [d, realpathSync.native(d)]);
  const recordText = () => (existsSync(pendingRecordPath(f.env)) ? readFileSync(pendingRecordPath(f.env), 'utf8') : null);
  /** The rollback after a kill lists the file, once, whichever of its two reasons it has, and it is over. */
  const listsItOnce = async (where: object) => {
    const said = await rollbackAfterKill();
    const text = said instanceof Error ? said.message : '';
    expect({ ...where, paths: times(text, `${SKILL}: `), reason: text.includes(LINE()) || text.includes(`${SKILL}: ${GONE()}`) }, String(said)).toEqual({ ...where, paths: 1, reason: true });
    expect(tree(A)).toEqual({});
    await over();
  };
  /** `run` stopped before and after its calls, STRIDE apart, each time from a fresh `prepare`, then `check`. `last`: the record as the stopped run last had it.
   *  `ended`: how the run ends when nothing stops it, asked of each one that ran to its end. `when`: the calls that count. */
  type End = NonNullable<Awaited<ReturnType<typeof stopAt>>['end']>;
  const applied = (end: End) => expect(end).toMatchObject({ value: { status: 'applied' } });
  const failed = (text: string) => (end: End) => expect('error' in end ? messageOf(end.error) : end).toContain(text);
  /** A call's folder or file by its path in the repository, whichever way the path was written (a link, a short name of Windows). */
  const nameOf = (target: string) => {
    const real = (p: string) => (existsSync(p) ? realpathSync.native(p) : p);
    return real(target) === real(path.dirname(pendingRecordPath(f.env))) ? "the user's own folder" : path.relative(real(f.root), real(target));
  };
  const sweep = async <T>(prepare: () => Promise<T>, run: (t: T) => Promise<unknown>, ended: (end: End) => void, check: (where: { n: number; after: boolean }, last: string) => Promise<void>, when: () => When = () => () => true, stride = STRIDE) => {
    for (const after of [false, true]) {
      for (let n = 1; ; n += stride) {
        await dropFixture(f);
        f = await makeFixture();
        mkdirSync(at(A), { recursive: true });
        linkTo(A);
        const t = await prepare();
        let last = '';
        const calls: [op: string, target: string][] = [];
        const counts = when();
        const { stopped: killed, ops, refused, end } = await stopAt(scope(), { n, after }, () => run(t), (op, args) => {
          if (!counts(op, args)) return false;
          last = recordText() ?? last;
          calls.push([op, args[0]!]);
          return true;
        });
        if (killed) {
          await check({ n, after }, last);
          continue;
        }
        ended(end!);
        if (ops < n) break;
        // call n was refused, so the run was never stopped after it, and it is not the end: only a folder an apply makes sure
        // of, which is there: .izzy-ds or the user's own. An EACCES, say, is another thing. The user's own is refused on
        // Windows alone: ensureUserFolder calls mkdir there each time and takes the EEXIST, where on macOS and Linux it looks
        // first and makes only what is missing
        const [op, target] = calls[n - 1]!;
        expect({ n, after, call: `${op} ${nameOf(target)}`, code: (refused as NodeJS.ErrnoException | undefined)?.code }).toEqual({ n, after: true, call: expect.stringMatching(/^mkdir (\.izzy-ds|the user's own folder)$/), code: 'EEXIST' });
      }
    }
  };

  it("a sweep fails on a refused call that is not the folder that is there, and on a run that ends another way than it should", async () => {
    let refusing = false; // from the apply on: the plan is saved below .izzy-ds too
    const prepare = async () => ((refusing = false), planned(f, draft('update', [CREATE])));
    const refused = (p: Plan) => ((refusing = true), resume(p));
    const swallowed = (p: Plan) => refused(p).catch(() => ({ status: 'applied' }));
    const makes = () => ((op, args) => op === 'mkdir' && path.basename(args[0]!) === '.izzy-ds') as When;
    const all = (run: (p: Plan) => Promise<unknown>) => caught(sweep(prepare, run, applied, async () => {}, makes, 1));
    const real = promises.mkdir;
    promises.mkdir = (async (...args: Parameters<typeof real>) => {
      if (refusing && path.basename(String(args[0])) === '.izzy-ds') throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); // test input
      return real(...args);
    }) as typeof real;
    syncBuiltinESMExports();
    try {
      expect(await all(swallowed)).toMatchObject({ actual: { n: 1, after: true, call: 'mkdir .izzy-ds', code: 'EACCES' } });
      expect(await all(refused)).toMatchObject({ actual: { error: expect.any(Error) } });
    } finally {
      promises.mkdir = real;
      syncBuiltinESMExports();
    }
  });

  it("a sweep goes on past a refused mkdir of the user's own folder, which Windows asks for each time, and of no other folder", async () => {
    const own = () => path.dirname(pendingRecordPath(f.env));
    const run = (dir: () => string) => () => promises.mkdir(dir()).catch(() => undefined).then(() => ({ status: 'applied' }));
    const all = (dir: () => string) => caught(sweep(() => planned(f, draft('update', [CREATE])), run(dir), applied, async () => {}, undefined, 1));
    expect(await all(own)).toBeUndefined();
    expect(await all(() => at(A))).toMatchObject({ actual: { n: 1, after: true, call: `mkdir ${path.normalize(A)}`, code: 'EEXIST' } });
  });

  it('stopped before the folder it made again is in its place, an empty one put there', async () => {
    const segment = () => record().segments['.claude/skills/izzy-ds']!;
    const p = await written();
    const first = segment();
    expect(first.placed).toBe(true);
    away();
    await stopped(p, placingInner, false);
    expect(segment()).toMatchObject({ placed: false });
    expect(segment().ino).not.toBe(first.ino);
    expect(record().displaced).toEqual([ENTRY]);
    mkdirSync(at(MADE[1]!));
    const { code, said } = await cli();
    expect(code).toBe(2);
    await over();
    expect(entries(said)).toEqual([`.claude/skills/izzy-ds: izzy-ds never placed it there${LEFT}`, holds('skills'), SKILL]);
    expect(said).toContain(LINE());
    expect(readFileSync(at('tools/away/SKILL.md'), 'utf8')).toBe(NEW);
  });

  it.each([
    ['its own folder', MADE[1]!],
    ['the folder above it', MADE[0]!],
  ])('%s moved away, resumed and stopped after its write: the new file goes, the first is listed, once', async (_, folder) => {
    const p = await written();
    away(folder);
    await stopped(p, renaming(p), true);
    const { said, kept } = await rolledBack(p);
    expect(kept).toEqual([SKILL]);
    expect(entries(said)).toEqual([SKILL]);
    expect(messageOf(said)).toContain(LINE(folder));
    expect(tree(A)).toEqual({});
  });

  it('resumed twice, the folder gone each time: one entry', async () => {
    const p = await written();
    away();
    await stopped(p, renaming(p), true);
    rmSync(at(MADE[0]!), { recursive: true });
    await stopped(p, renaming(p), true);
    expect(record().displaced).toEqual([ENTRY]);
    expect(entries((await rolledBack(p)).said)).toEqual([SKILL]);
  });

  it('two files, each one\'s folder gone at a resume of its own: both are listed', async () => {
    const other = '.claude/other/c.md';
    const p = await planned(f, draft('update', [CREATE, { ...CREATE, path: other } as ApplyStep]));
    await stopped(p, renaming(p), true);
    away();
    const writing: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'c.md';
    await stopped(p, writing, true);
    renameSync(at(`${A}/other`), at('tools/away-too'));
    await stopped(p, writing, true);
    expect(record().displaced).toEqual([ENTRY, { path: other, why: `a ${FULL(`${A}/other`, other)}`, copy: null }]);
    expect(entries(await caught(rollbackPending(f.root, f.env)))).toEqual([SKILL, LINE(`${A}/other`, other)]);
    await over();
  });

  it('a file in another folder, and one that a skipped step found there with its bytes: no entry for either', async () => {
    const [elsewhere, found, third] = ['.claude/other/c.md', '.claude/skills/izzy-ds/found.md', '.claude/skills/izzy-ds/third.md'];
    const create = (rel: string) => ({ ...CREATE, path: rel }) as ApplyStep;
    const p = await planned(f, draft('update', [CREATE, create(elsewhere), INSTALL, create(found), INSTALL, create(third)], { packageManager: 'npm' }));
    // test input: the first command writes the very bytes the plan has for found.md, the second one takes the folder away
    const { runner } = fakeRunner((_, n) => (n === 1 ? writeFileSync(at(`${MADE[1]}/found.md`), NEW) : away(), 0));
    expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p, { runner }), (op, args) => op === 'rename' && path.basename(args[1]!) === 'third.md')).stopped).toBe(true);
    expect(Object.keys(tree('tools/away')).sort()).toEqual(['tools/away/SKILL.md', 'tools/away/found.md']);
    expect(record().displaced).toEqual([ENTRY]);
  });

  // issue #299: no stop between the two folders. A command of the plan (a stand-in, test input) takes the first one away
  describe('a command of the plan takes the folder away, and a later step makes it anew for another file', () => {
    const second = '.claude/skills/izzy-ds/second.md';
    const plan = () => planned(f, draft('update', [CREATE, INSTALL, { ...CREATE, path: second } as ApplyStep, INSTALL], { packageManager: 'npm' }));
    const runner = () => fakeRunner((_, n) => (n === 1 ? (away(), 0) : 1)).runner;

    it('the plan fails: its own rollback is not finished, and --rollback lists the first file alone', async () => {
      const p = await plan();
      expect(messageOf(await caught(resume(p, { runner: runner() })))).toContain(`the rollback is not finished: it restored ${second} but couldn't restore ${SKILL}: a ${WENT()}; run `);
      expect(record().displaced).toEqual([ENTRY]);
      const { code, said } = await cli();
      expect({ code, entries: entries(said) }).toEqual({ code: 2, entries: [SKILL] });
      expect(said).toContain(LINE());
      expect(tree(A)).toEqual({});
      await over();
    });

    it('killed right after the second file was written: --rollback lists the first', async () => {
      const p = await plan();
      expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p, { runner: runner() }), (op, args) => op === 'rename' && path.basename(args[1]!) === 'second.md')).stopped).toBe(true);
      const said = await caught(rollbackPending(f.root, f.env));
      expect({ entries: entries(said), restored: (said as ApplyError).restored }).toEqual({ entries: [SKILL], restored: [second] });
      expect(messageOf(said)).toContain(LINE());
      await over();
    });

    it('killed at any call: the rollback lists the first file once its folder went, and nothing before that', { timeout: limit(1_800_000) }, async () => {
      const seen = { listed: 0, silent: 0 };
      await sweep(plan, (p) => resume(p, { runner: runner() }), failed('the rollback is not finished'), async (where) => {
        if (existsSync(at('tools/away'))) {
          await listsItOnce(where);
          seen.listed++;
        } else {
          expect(await rollbackAfterKill(), JSON.stringify(where)).toBeInstanceOf(Array);
          seen.silent++;
        }
        expect(tree(A)).toEqual({});
      });
      expect(Math.min(seen.listed, seen.silent)).toBeGreaterThan(2);
      console.info(`sweep of the command's: ${seen.listed} listed, ${seen.silent} silent`);
    });
  });

  it.each([
    ['is deleted', () => rmSync(at(MADE[1]!), { recursive: true })],
    ['is moved away', () => away()],
  ])('its folder %s, and the resumed apply runs to its end: applied, and nothing is left pending', async (_, then) => {
    const p = await written();
    then();
    expect(await resume(p)).toMatchObject({ status: 'applied' });
    expect(readFileSync(at(FILE), 'utf8')).toBe(NEW);
    await over();
  });

  it('a stop before any folder was in its place, and one with the folder there: no entry', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, placingFolder, false);
    await stopped(p, renaming(p), true);
    unlinkSync(at(FILE)); // the file alone deleted, its folder as it was
    await stopped(p, renaming(p), true);
    expect(record().displaced).toBeUndefined();
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([SKILL]);
  });

  it("the resumed apply's own rollback: not finished while the first file is unsaid, and --rollback finishes it with the line", async () => {
    const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
    await stopped(p, renaming(p), true);
    away();
    const said = messageOf(await caught(resume(p, { runner: fakeRunner(() => 1).runner })));
    expect(said).toContain(`the rollback is not finished: it restored ${SKILL} but couldn't restore ${SKILL}: a ${WENT()}; run `);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    expect(tree(A)).toEqual({});
    const last = await cli();
    expect(last.code).toBe(2);
    expect(entries(last.said)).toEqual([SKILL]);
    expect(last.said).toContain(LINE());
    await over();
  });

  describe('a rollback that lists the path itself too: one line, with both reasons', () => {
    it('its folder moved away again', async () => {
      const p = await written();
      away();
      await stopped(p, renaming(p), true);
      renameSync(at(MADE[1]!), at('tools/again'));
      const { said } = await rolledBack(p);
      expect(times(messageOf(said), `${SKILL}: `)).toBe(1);
      expect(messageOf(said)).toContain(`${SKILL}: ${GONE()}${LEFT}${toUndo(FILE)}. A ${FULL()}.`);
    });

    it("the team's own change in the new file", async () => {
      const p = await written();
      away();
      await stopped(p, renaming(p), true);
      writeFileSync(at(FILE), TEAM);
      const said = messageOf(await caught(rollbackPending(f.root, f.env)));
      expect(times(said, `${SKILL}: `)).toBe(1);
      expect(said).toContain(`${SKILL}: changed since the apply stopped; izzy-ds kept your version (the apply had created it). A ${FULL()}.`);
      expect(readFileSync(at(FILE), 'utf8')).toBe(TEAM);
      await over();
    });

    it("in the apply's own rollback", async () => {
      const p = await planned(f, draft('update', [CREATE, INSTALL], { packageManager: 'npm' }));
      await stopped(p, renaming(p), true);
      away();
      const runner = fakeRunner(() => (renameSync(at(MADE[1]!), at('tools/again')), 1)).runner;
      const said = messageOf(await caught(resume(p, { runner })));
      expect(times(said, `${SKILL}: `)).toBe(1);
      expect(said).toContain(`${SKILL}: ${GONE()}; also, a ${WENT()}; run `);
      expect(times(messageOf((await rolledBack(p)).said), `${SKILL}: `)).toBe(1);
    });
  });

  it('no link on the path: no entry, and the rollback says nothing of the file, as before', async () => {
    unlinkSync(at('.claude'));
    mkdirSync(at('.claude'));
    const p = await written();
    renameSync(at('.claude/skills/izzy-ds'), at('tools/away'));
    await stopped(p, renaming(p), true);
    expect(record().displaced).toBeUndefined();
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([SKILL]);
  });

  // wherever the resume is killed, the apply is applied or its rollback lists the file. Every 23rd call; the nightly run every one
  it('killed at any call of the resume: the rollback lists the file, once', { timeout: limit(1_800_000) }, async () => {
    const seen = { listed: 0, applied: 0, saved: new Set<boolean>() };
    const prepare = async () => {
      const p = await written();
      away();
      return p;
    };
    await sweep(prepare, (p) => resume(p), applied, async (where) => {
      const { pending, entries: applied } = await loadJournal(f.root);
      if (pending === null && applied.length > 0) return void seen.applied++;
      seen.saved.add(record().displaced !== undefined);
      await listsItOnce(where);
      seen.listed++;
    });
    expect(seen.listed).toBeGreaterThan(4);
    expect([...seen.saved].sort()).toEqual([false, true]); // stops before the new entry was saved, and after
    console.info(`sweep of the resume: ${seen.listed} listed, ${seen.applied} applied`);
  });

  it('its rollback killed at any call: the next one lists the file, once', { timeout: limit(1_800_000) }, async () => {
    const seen = { listed: 0, retired: 0 };
    const prepare = async () => {
      const p = await written();
      away();
      await stopped(p, renaming(p), true);
    };
    await sweep(prepare, () => rollbackPending(f.root, f.env), failed(LINE()), async (where, last) => {
      if (recordText() === null) {
        // retired: the line was in the list the rollback was about to print (a known limit of every line, the test below)
        expect((await loadJournal(f.root)).pending).toBeNull();
        expect(Object.values((JSON.parse(last) as { transactions: Record<string, { kept?: object[] }> }).transactions)[0]!.kept, JSON.stringify(where)).toEqual([ENTRY]);
        return void seen.retired++;
      }
      await listsItOnce(where);
      seen.listed++;
    });
    expect(seen.listed).toBeGreaterThan(4);
    console.info(`sweep of the rollback: ${seen.listed} listed, ${seen.retired} retired`);
  });

  describe('killed at a boundary: the line, once', () => {
    const onRecord = (args: readonly string[]) => path.basename(args[0]!) === 'pending.json' && !path.dirname(args[0]!).endsWith('.lock');
    const saves = (has: string): When => (op, args) => op === 'rename' && path.basename(args[1]!) === 'pending.json' && !path.dirname(args[1]!).endsWith('.lock') && readFileSync(args[0]!, 'utf8').includes(has);
    const PLACED = () => {
      let there = false;
      return ((op, args) => ((there ||= placingInner(op, args)), there && saves('"displaced"')(op, args))) as When;
    };

    it.each<[string, () => When, boolean]>([
      ['before the folder made anew is in its place', () => placingInner, false],
      ['after it is in its place', () => placingInner, true],
      ['before that is saved', PLACED, false],
      ['after that is saved', PLACED, true],
    ])('the resume, %s', async (_, when, after) => {
      const p = await written();
      away();
      expect((await stopAt(scope(), { n: 1, after }, () => resume(p), when())).stopped).toBe(true);
      expect(record().displaced).toEqual([ENTRY]);
      await listsItOnce({});
    });

    it.each<[string, When, boolean]>([
      ['before its list is saved', saves('"kept"'), false],
      ['after its list is saved', saves('"kept"'), true],
      ['before its record goes', (op, args) => op === 'unlink' && onRecord(args), false],
    ])('the rollback, %s', async (_, when, after) => {
      const p = await written();
      away();
      await stopped(p, renaming(p), true);
      expect((await stopAt(scope(), { n: 1, after }, () => rollbackPending(f.root, f.env), when)).stopped).toBe(true);
      await listsItOnce({});
    });

    // a known limit of every line of a rollback, not of this one alone: the record goes, then the list is printed
    it('the rollback of a caller with no `report`, after its record is gone and before it says anything: the line is lost, as every other one (issue #309: the CLI says it first)', async () => {
      const p = await written();
      away();
      await stopped(p, renaming(p), true);
      const { stopped: killed } = await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), (op, args) => op === 'unlink' && onRecord(args));
      expect({ killed, record: recordText() }).toEqual({ killed: true, record: null });
      expect(await caught(rollbackPending(f.root, f.env))).toEqual([]);
    });
  });

  it('never written: its own folder was not made yet when the one above it was moved away: no entry', async () => {
    const p = await planned(f, draft('update', [CREATE]));
    await stopped(p, (op, args) => makingFolder(op, args) && existsSync(at(MADE[0]!)), false);
    expect(record().segments).toMatchObject({ '.claude/skills': { placed: true } });
    expect(record().segments['.claude/skills/izzy-ds']).toBeUndefined();
    away(MADE[0]);
    await stopped(p, renaming(p), true);
    expect(record().displaced).toBeUndefined();
    expect(await caught(rollbackPending(f.root, f.env))).toEqual([SKILL]);
  });

  describe('a stop between two steps: the one the resume starts at was never begun', () => {
    const second = '.claude/skills/izzy-ds/second.md';
    /** SKILL.md written, its folder moved away by the command, and the run stopped once its checkpoint says so. */
    const between = async () => {
      const p = await planned(f, draft('update', [CREATE, INSTALL, { ...CREATE, path: second } as ApplyStep], { packageManager: 'npm' }));
      const checkpoint: When = (op, args) => op === 'rename' && existsSync(at('tools/away')) && path.basename(args[1]!) === 'progress.json' && /"done": ?2/.test(readFileSync(args[0]!, 'utf8'));
      const { runner } = fakeRunner(() => (away(), 0));
      expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p, { runner }), checkpoint)).stopped).toBe(true);
      return p;
    };
    const writing: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'second.md';

    it('no entry for its file', async () => {
      const p = await between();
      await stopped(p, writing, true);
      expect(record().displaced).toEqual([ENTRY]);
      expect(entries(await caught(rollbackPending(f.root, f.env)))).toEqual([SKILL]);
      await over();
    });

    it('the checkpoint lost: izzy-ds can not tell, so the file the resume starts at is listed', async () => {
      const p = await written();
      for (const dir of [path.dirname(pendingRecordPath(f.env)), at(stagingDir(p.digest))]) {
        for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
          const file = path.join(e.parentPath, e.name);
          if (e.isFile() && /"done": ?\d/.test(readFileSync(file, 'utf8'))) rmSync(file);
        }
      }
      away();
      await stopped(p, renaming(p), true);
      expect(record().displaced).toEqual([ENTRY]);
    });
  });

  it('two files in the folder, one written by a step that is done, and it goes after the resume looked: both are listed', async () => {
    const second = '.claude/skills/izzy-ds/second.md';
    const p = await planned(f, draft('update', [CREATE, { ...CREATE, path: second } as ApplyStep]));
    const writing: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'second.md';
    await stopped(p, writing, false);
    // the resume finds SKILL.md where it wrote it, removes the temporary file of the second, and the folder goes right then
    const real = promises.unlink;
    let gone = false;
    promises.unlink = (async (file: Parameters<typeof real>[0]) => {
      await real(file);
      if (!gone && path.basename(path.dirname(String(file))) === 'izzy-ds' && path.basename(String(file)).startsWith('.izzy-tmp-')) (gone = true), away();
    }) as typeof real;
    syncBuiltinESMExports();
    try {
      await stopped(p, writing, true);
    } finally {
      promises.unlink = real;
      syncBuiltinESMExports();
    }
    expect(gone).toBe(true);
    expect(tree('tools/away')).toEqual({ 'tools/away/SKILL.md': NEW });
    expect(entries(await caught(rollbackPending(f.root, f.env)))).toEqual([SKILL, LINE(MADE[1], second)]);
    await over();
  });

  describe('a record that is replaced or dropped: its entries are said first, or go with it', () => {
    const resumedOnce = async () => {
      const p = await written();
      away();
      await stopped(p, renaming(p), true);
      expect(record().displaced).toEqual([ENTRY]);
      return p;
    };
    const editJournal = (edit: (pending: { id: string; backups: Record<string, string | null> }) => void) => {
      const file = at('.izzy-ds/journal.json');
      const journal = JSON.parse(readFileSync(file, 'utf8')) as { pending: Parameters<typeof edit>[0] };
      edit(journal.pending);
      writeFileSync(file, JSON.stringify(journal));
    };

    it("the journal's backups aren't the recorded ones: the listing says it", async () => {
      await resumedOnce();
      editJournal((pending) => (pending.backups['docs/x.md'] = null));
      const said = await caught(rollbackPending(f.root, f.env));
      expect(String(said)).toContain("whose backups in the journal aren't the ones izzy-ds recorded");
      expect(times(String(said), LINE())).toBe(1);
      await over();
    });

    it('.izzy-ds deleted, the journal and the copies with it: the rollback is done from the record, and says it', async () => {
      await resumedOnce();
      rmSync(at('.izzy-ds'), { recursive: true });
      const said = await caught(rollbackPending(f.root, f.env));
      expect(entries(said)).toEqual([SKILL]);
      expect(messageOf(said)).toContain(LINE());
      expect(tree(A)).toEqual({});
      await over();
    });

    // An apply that may have been committed: its record says it had done every step, and with the journal and the copies gone
    // nothing says whether it was. Undone from the record, what it created would go and what it wrote over would stay
    describe('the commit, and the journal gone after a stop beside it', () => {
      const HOST = 'docs/host.md';
      const JOURNAL = '.izzy-ds/journal.json';
      /** A plan that writes over a file and creates one, stopped once the second was written, and that one's folder moved away. */
      const twoFiles = async () => {
        await writeRepoFile(f.root, HOST, OLD);
        await writeRepoFile(f.root, 'src/read.md', TEAM); // one the plan only reads: no file of the apply's
        const p = await planned(f, draft('init', [{ kind: 'integrate', path: HOST, before: OLD, after: NEW, description: 'change' }, CREATE], { reads: ['src/read.md'] }));
        await stopped(p, renaming(p), true);
        away();
        return p;
      };
      const files = () => ({ ...tree('docs'), ...tree(A) });
      const APPLIED = { [HOST]: NEW, [MADE[0]!]: null, [MADE[1]!]: null, [FILE]: NEW };
      const BEFORE = { [HOST]: OLD };
      const ofJournal: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'journal.json';
      const says = (p: Plan) => `the apply ${p.digest} may have been applied in full, but ${JOURNAL} doesn't list it, and the copies izzy-ds made before it are gone (of ${HOST}), so izzy-ds changed none of its files: ${SKILL}, ${HOST}; izzy-ds no longer counts it as pending; to keep it, plan the command again; to undo it, delete the files it created (${SKILL}) and bring the others back as they were before it (git -C ${realpathSync.native(f.root)} status --ignored shows what is new or changed). ${LINE()}`;
      const savesCompleted: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'pending.json' && !path.dirname(args[1]!).endsWith('.lock') && readFileSync(args[0]!, 'utf8').includes('"completed"');

      const sweptCopies = (p: Plan): When => (op, args) => op === 'rm' && args[0]!.endsWith(path.basename(stagingDir(p.digest)));

      it.each<[string, When, boolean, boolean]>([
        ['right before its record says it had done every step', savesCompleted, false, false],
        ['right after that', savesCompleted, true, true],
        ['right before the journal is saved', ofJournal, false, true],
        ['right after that', ofJournal, true, true],
      ])('stopped %s, and .izzy-ds deleted', async (_, when, after, maybe) => {
        const p = await twoFiles();
        expect((await stopAt(scope(), { n: 1, after }, () => resume(p), when)).stopped).toBe(true);
        expect(files()).toEqual(APPLIED);
        rmSync(at('.izzy-ds'), { recursive: true });
        const said = await caught(rollbackPending(f.root, f.env));
        if (maybe) {
          expect((said as Error).message).toBe(says(p));
          expect(files()).toEqual(APPLIED);
        } else {
          // never committed, as the record proves: what is still the apply's own goes, and the file whose copy went is listed
          expect(entries(said).map((e) => e.split(': ')[0])).toEqual([HOST, SKILL]);
          expect(messageOf(said)).toContain(LINE());
          expect(files()).toEqual({ [HOST]: NEW });
        }
        await over();
      });

      it('through the CLI: exit 2; stopped once the listing is saved, the next one says the same', async () => {
        const p = await twoFiles();
        expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p), sweptCopies(p))).stopped).toBe(true);
        rmSync(at(JOURNAL));
        const saved: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'pending.json' && !path.dirname(args[1]!).endsWith('.lock');
        expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), saved)).stopped).toBe(true);
        const { code, said } = await cli();
        expect({ code, said }).toEqual({ code: 2, said: expect.stringContaining(says(p)) });
        expect(files()).toEqual(APPLIED);
        await over();
      });

      it('the journal still names it: applied, and nothing is said or changed', async () => {
        const p = await twoFiles();
        expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p), sweptCopies(p))).stopped).toBe(true);
        expect(await caught(rollbackPending(f.root, f.env))).toEqual([]);
        expect(files()).toEqual(APPLIED);
        await over();
      });

      it("the journal names another's apply as pending: the listing, and what is still pending with its way out", async () => {
        const p = await twoFiles();
        const other = { ...(await loadJournal(f.root)).pending!, id: OTHER, backups: {}, stateDir: '/nowhere/izzy-ds' }; // test input: a teammate's, checked out
        expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p), sweptCopies(p))).stopped).toBe(true);
        writeFileSync(at(JOURNAL), JSON.stringify({ version: 1, entries: [], pending: other }));
        const notes: string[] = [];
        const said = await caught(rollbackPending(f.root, f.env, { note: (n) => void notes.push(n) }));
        expect((said as Error).message).toBe(says(p));
        expect(notes.join('\n')).toContain(OTHER);
        expect(files()).toEqual(APPLIED);
        expect((await loadJournal(f.root)).pending?.id).toBe(OTHER);
      });

      it('no entry in its record, and no copy it needs, as it only created a file: undone whole (issue #314)', async () => {
        const p = await planned(f, draft('update', [CREATE]));
        expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p), sweptCopies(p))).stopped).toBe(true);
        expect(record().displaced).toBeUndefined();
        rmSync(at(JOURNAL));
        expect(await caught(rollbackPending(f.root, f.env))).toContain(SKILL);
        expect(tree(A)).toEqual({});
        await over();
      });

      it('an entry in its record, and no copy it needs: undone whole, and the entry is said', async () => {
        const p = await resumedOnce();
        expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p), sweptCopies(p))).stopped).toBe(true);
        rmSync(at(JOURNAL));
        const said = await caught(rollbackPending(f.root, f.env));
        expect(entries(said)).toEqual([SKILL]);
        expect(times(messageOf(said), LINE())).toBe(1);
        expect(tree(A)).toEqual({});
        await over();
      });

      it("the journal's temporary file goes too", async () => {
        const p = await twoFiles();
        expect((await stopAt(scope(), { n: 1, after: false }, () => resume(p), ofJournal)).stopped).toBe(true);
        for (const rel of [JOURNAL, '.izzy-ds/staging']) rmSync(at(rel), { recursive: true });
        const temps = () => readdirSync(at('.izzy-ds')).filter((n) => n.startsWith('.izzy-tmp-'));
        expect(temps()).toHaveLength(1);
        expect(((await caught(rollbackPending(f.root, f.env))) as Error).message).toBe(says(p));
        expect(temps()).toEqual([]);
        await over();
      });

      it('its copies there, so it is undone, and that rollback stopped once they are gone: the next one finishes it, and does not say it changed nothing', async () => {
        const p = await twoFiles();
        expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p), ofJournal)).stopped).toBe(true);
        rmSync(at(JOURNAL));
        expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), sweptCopies(p))).stopped).toBe(true);
        expect(files()).toEqual(BEFORE);
        expect(entries(await caught(rollbackPending(f.root, f.env)))).toEqual([SKILL]);
        await over();
      });

      it("a record that can't tell (an older izzy-ds's, or one --adopt took over): the same", async () => {
        const p = await twoFiles();
        await stopped(p, renaming(p), true);
        const file = pendingRecordPath(f.env);
        const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { marksCompletion?: true }> };
        for (const r of Object.values(all.transactions)) delete r.marksCompletion; // test input: as such a record is
        writeFileSync(file, JSON.stringify(all));
        rmSync(at('.izzy-ds'), { recursive: true });
        expect(((await caught(rollbackPending(f.root, f.env))) as Error).message).toBe(says(p));
        expect(files()).toEqual(APPLIED);
        await over();
      });

      // every call from the journal's save on: nothing of the apply is changed, or, with every copy there, all of it is undone
      it('killed at any call of the clean-up after it, and the journal gone: all of it stays or all of it is undone', { timeout: limit(1_800_000) }, async () => {
        const seen = { stays: 0, undone: 0, over: 0 };
        const cleanUp = () => {
          let committed = false;
          return ((op, args) => {
            const now = committed;
            committed ||= ofJournal(op, args);
            return now;
          }) as When;
        };
        await sweep(twoFiles, (p) => resume(p), applied, async (where) => {
          expect(files(), JSON.stringify(where)).toEqual(APPLIED);
          rmSync(at(JOURNAL));
          const copies = existsSync(at('.izzy-ds/staging')) && readdirSync(at('.izzy-ds/staging')).length > 0;
          const pending = recordText() !== null;
          const said = await rollbackAfterKill();
          const text = said instanceof Error ? said.message : '';
          expect({ ...where, tree: files(), lines: times(text, `${SKILL}: `) }, String(said)).toEqual({ ...where, tree: copies ? BEFORE : APPLIED, lines: pending ? 1 : 0 });
          await over();
          seen[copies ? 'undone' : pending ? 'stays' : 'over']++;
        }, cleanUp, Math.min(STRIDE, 5)); // under 80 calls: every 5th
        expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(0);
        console.info(`sweep of the clean-up: ${seen.stays} stay, ${seen.undone} undone, ${seen.over} with the record gone`);
      });
    });

    it('.izzy-ds deleted, and a new apply instead: it does not start over the record', async () => {
      const p = await resumedOnce();
      rmSync(at('.izzy-ds'), { recursive: true });
      const said = await caught(resume(p));
      expect(record().displaced, String(said)).toEqual([ENTRY]);
    });

    const OTHER = `sha256:${'e'.repeat(64)}`;
    it("--adopt of the journal's transaction, and this user's record is another unfinished one's: that one is rolled back first, and says it", async () => {
      await resumedOnce();
      const file = pendingRecordPath(f.env);
      const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { id: string }> };
      for (const r of Object.values(all.transactions)) r.id = OTHER; // test input: the record is another transaction's
      writeFileSync(file, JSON.stringify(all));
      const said = await caught(adoptPending(f.root, f.env));
      expect(times(messageOf(said), WENT())).toBe(1);
      expect(existsSync(file)).toBe(false);
      expect((await loadJournal(f.root)).pending).not.toBeNull(); // the journal's own is still to be adopted
    });
  });

  it('one file by two spellings of the link, on a disk that takes them for one: one entry, one line', async ({ skip }) => {
    if (!existsSync(at('.Claude'))) skip('this disk tells .claude and .Claude apart');
    const other = SKILL.replace('.claude', '.Claude');
    const p = await planned(f, draft('update', [CREATE, INSTALL, { ...CREATE, path: other } as ApplyStep], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (away(), 0));
    const writing: When = (op, args) => op === 'rename' && path.basename(args[0]!) === tempNameFor(p.digest, 'file', other);
    for (const again of [false, true]) {
      if (again) renameSync(at(MADE[1]!), at('tools/away-too'));
      expect((await stopAt(scope(), { n: 1, after: true }, () => resume(p, { runner }), writing)).stopped).toBe(true);
      expect(record().displaced).toEqual([ENTRY]);
    }
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(times(said, WENT()), said).toBe(1);
    expect(tree(A)).toEqual({});
    await over();
  });

  it('two files in one folder whose names differ in case alone, on a disk that tells them apart: two entries', async ({ skip }) => {
    if (existsSync(at('.Claude'))) skip('this disk takes the two names for one');
    const [other, third] = ['.claude/skills/izzy-ds/skill.md', '.claude/skills/izzy-ds/third.md'];
    const p = await planned(f, draft('update', [CREATE, { ...CREATE, path: other } as ApplyStep, INSTALL, { ...CREATE, path: third } as ApplyStep], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => (away(), 0));
    await stopAt(scope(), { n: 1, after: true }, () => resume(p, { runner }), (op, args) => op === 'rename' && path.basename(args[1]!) === 'third.md');
    expect(record().displaced).toEqual([ENTRY, { ...ENTRY, path: other, why: `a ${FULL(MADE[1], other)}` }]);
  });

  it.each([['before', false], ['after', true]])('killed right %s the save that records the folder made anew: the line, once', async (_, after) => {
    const p = await written();
    away();
    const state = path.dirname(pendingRecordPath(f.env));
    let made = false;
    const saving: When = (op, args) => {
      made ||= makingFolder(op, args);
      return made && op === 'rename' && path.basename(args[1]!) === 'pending.json' && !path.dirname(args[1]!).endsWith('.lock'); // onto the record itself, not into its lock's folder first
    };
    expect((await stopAt([f.root, state].flatMap((d) => [d, realpathSync.native(d)]), { n: 1, after }, () => resume(p), saving)).stopped).toBe(true);
    expect(record().displaced).toEqual(after ? [ENTRY] : undefined);
    const said = await caught(rollbackPending(f.root, f.env));
    await over();
    expect(tree(A)).toEqual({}); // the temporary folder too
    expect(entries(said)).toEqual([SKILL]);
    expect(messageOf(said)).toContain(after ? LINE() : `${SKILL}: ${GONE()}${LEFT}`);
  });
});

describe('--rollback --adopt, the record lost', () => {
  const adopt = () => adoptPending(f.root, f.env);

  it.each([
    ['the link where it was', false],
    ['the link moved', true],
  ])('%s: the temporary file goes by its name; the folders stay, and are listed', async (_, move) => {
    const p = await killed();
    rmSync(pendingRecordPath(f.env));
    if (move) linkTo(B);
    const { said } = await rolledBack(p, adopt);
    const line = (rel: string, why: string) => `.claude/${rel}: it wasn't there when the apply began, and izzy-ds has no record of making it${why}${LEFT}${move ? toUndo(`${A}/${rel}`) : ''}`;
    expect(entries(said)).toEqual([SKILL, line('skills/izzy-ds', ''), line('skills', '; it holds files izzy-ds never wrote')]);
    expect(Object.keys(tree(A))).toEqual(MADE);
    expect(tree(B)).toEqual({});
  });
});

describe('the rule a rollback must keep (helpers/rollback-rule.ts)', () => {
  /** What the rule says of a rollback after which `then` happens (a test input: something no rollback may do). */
  const ruled = async (p: Plan, then: () => unknown) =>
    caught(
      rolledBack(p, async () => {
        const r = await caught(rollbackPending(f.root, f.env));
        await then();
        if (r instanceof Error) throw r;
        return r;
      }),
    );

  /** What a failed assertion of the rule names, its difference included. */
  const failed = (e: unknown) => {
    expect((e as Error).name).toBe('AssertionError');
    const { message, actual, expected } = e as Error & { actual?: unknown; expected?: unknown };
    return JSON.stringify([message, actual, expected]);
  };

  it('(i) a file under the temporary name in the folder the link leads to now breaks it: one that appears', async () => {
    const p = await killed();
    const there = `${B}/skills/izzy-ds/${path.basename(temp(p))}`;
    mkdirSync(at(`${B}/skills/izzy-ds`), { recursive: true });
    linkTo(B);
    const broken = await ruled(p, () => writeRepoFile(f.root, there, NEW));
    expect(failed(broken)).toContain(path.basename(there));
  });

  it('(i) the same, for one that goes', async () => {
    const p = await killed();
    const there = `${B}/skills/izzy-ds/${path.basename(temp(p))}`;
    await writeRepoFile(f.root, there, NEW);
    linkTo(B);
    expect(failed(await ruled(p, () => unlinkSync(at(there))))).toContain(path.basename(there));
  });

  it('(iv) a temporary file left at the recorded place unsaid breaks it', async () => {
    const p = await killed();
    expect(failed(await ruled(p, () => writeRepoFile(f.root, temp(p), NEW)))).toContain('leftover');
  });

  it('(iv) the same, for a folder', async () => {
    const p = await killed();
    expect(failed(await ruled(p, () => mkdirSync(at(MADE[0]!))))).toContain('leftover');
  });

  /** The team put a link at the temporary file's name after the stop. */
  const linkAtItsName = async () => {
    const p = await killed();
    await writeRepoFile(f.root, 'tools/notes.md', TEAM);
    await writeRepoFile(f.root, 'tools/other.md', TEAM);
    unlinkSync(at(temp(p)));
    symlinkSync('../../../notes.md', at(temp(p)));
    return p;
  };

  it.skipIf(process.platform === 'win32')("(i) a link of the team's at the temporary file's name stays, and is no leftover", async () => {
    const p = await linkAtItsName();
    expect((await rolledBack(p)).said).toEqual([]);
    expect(readlinkSync(at(temp(p)))).toBe('../../../notes.md');
  });

  it.skipIf(process.platform === 'win32').each([
    ['removed', () => {}],
    ['led elsewhere', (name: string) => symlinkSync('../../../other.md', at(name))],
  ])("(i) that link %s breaks it", async (_, put) => {
    const p = await linkAtItsName();
    const said = failed(
      await ruled(p, () => {
        unlinkSync(at(temp(p)));
        put(temp(p));
      }),
    );
    expect(said).toContain('notes.md');
  });

  it("(i) a folder of the team's at that name, removed, breaks it", async () => {
    const p = await killed();
    unlinkSync(at(temp(p)));
    mkdirSync(at(temp(p)));
    expect(failed(await ruled(p, () => rmdirSync(at(temp(p)))))).toContain(path.basename(temp(p)));
  });
});

it.skipIf(process.platform === 'win32')("the kill sweep's tree keeps a link `.claude` and a file `.claude@` apart", async () => {
  await writeRepoFile(f.root, '.claude@', TEAM);
  const before = await readTreeFoldersAndLinks(f.root);
  expect(before['.claude']).toEqual({ kind: 'link', value: A });
  expect(before['.claude@']).toEqual({ kind: 'file', value: TEAM });
  expect(before[A]).toEqual({ kind: 'folder', value: '' });
  unlinkSync(at('.claude@'));
  expect(await readTreeFoldersAndLinks(f.root)).not.toEqual(before);
});
