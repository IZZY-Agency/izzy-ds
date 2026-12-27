// What a stop leaves the next run to know (issues #314, #309, #300). Every repo, plan and file here is a test input.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import { draftedState } from '../../src/lifecycle/plan/plan-file.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
});
afterEach(async () => {
  await releaseStops();
  undo();
  await dropFixture(f);
});
const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const scope = () => [f.root, f.home].flatMap((d) => [d, realpathSync.native(d)]);
type When = NonNullable<Parameters<typeof stopAt>[3]>;
const caught = (run: Promise<unknown>): Promise<unknown> => run.catch((e: unknown) => e);
const messageOf = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const JOURNAL = '.izzy-ds/journal.json';

const STEPS: ApplyStep[] = [
  { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' },
  { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y2\n', description: 'edit' },
  { kind: 'create', path: 'docs/new.md', contents: 'new\n', owner: 'project' },
];
const FILES = ['docs/x.md', 'docs/y.md', 'docs/new.md'];
const files = () => FILES.map(read);
const BEFORE = ['x\n', 'y\n', null];
const APPLIED = ['x2\n', 'y2\n', 'new\n'];
const plan = async (): Promise<Plan> => {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  await writeRepoFile(f.root, 'docs/y.md', 'y\n');
  return planned(f, draft('init', STEPS));
};

describe('an apply stopped while its copies were being deleted, and its journal lost (#314)', () => {
  /** Stopped right before the delete of the copies: `rm` takes the folder in one call, so a kill inside it is made by hand. */
  const stoppedAtTheSweep = async (after = false, made = plan) => {
    const p = await made();
    const sweeps: When = (op, args) => op === 'rm' && args[0]!.endsWith(path.basename(stagingDir(p.digest)));
    expect((await stopAt(scope(), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, p)), sweeps)).stopped).toBe(true);
    if (made === plan) expect(files()).toEqual(APPLIED);
    return p;
  };

  const says = (p: Plan, went: string, are = 'some of the copies izzy-ds made before it are gone') =>
    `the apply ${p.digest} may have been applied in full, but ${JOURNAL} doesn't list it, and ${are}${went === '' ? '' : ` (of ${went})`}, ` +
    `so izzy-ds changed none of its files: ${[...FILES].sort().join(', ')}; izzy-ds no longer counts it as pending`;
  const UNUSABLE = "some of the copies izzy-ds made before it are gone or can't be used";
  const over = (staging = false) => {
    expect({ staging: existsSync(at('.izzy-ds/staging')), record: existsSync(pendingRecordPath(f.env)) }).toEqual({ staging, record: false });
  };
  const listed: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'journal.json' && !readFileSync(args[0]!, 'utf8').includes('"pending": {'); // the commit
  const copyOf = (p: Plan, rel: string) => backupPath(p.digest, rel);
  const isCopy = (p: Plan, rel: string) => `${copyOf(p, rel)} is ${rel}'s version from before the apply`;

  it('its commit mark saved, the journal silent and a copy missing: no file is changed, and the rollback says so and names the file', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(backupPath(p.digest, 'docs/x.md')));
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md')) });
    over(true);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    over(true);
  });

  it('the copies that are left stay, and the listing names each: git holds none of these edits', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(copyOf(p, 'docs/x.md')));
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(`the copies that are left stay: ${isCopy(p, 'docs/y.md')}`);
    expect(said).not.toContain(copyOf(p, 'docs/x.md'));
    expect(said).toContain(`delete ${stagingDir(p.digest)} once you no longer need them`);
    expect(read(copyOf(p, 'docs/y.md'))).toBe('y\n');
    // no later run takes them for its own debris, or asks about them
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(0);
    expect([...io.stdout, ...io.stderr].join('')).toBe('izzy-ds apply --rollback: restored 0 files\n');
    expect(read(copyOf(p, 'docs/y.md'))).toBe('y\n');
  });

  it('a copy that is there and no use: a folder, or other bytes: no file is changed, and what is there stays', async () => {
    for (const spoil of [(c: string) => mkdirSync(c), (c: string) => writeFileSync(c, 'other\n')]) {
      await dropFixture(f);
      f = await makeFixture();
      const p = await stoppedAtTheSweep();
      rmSync(at(copyOf(p, 'docs/x.md')));
      spoil(at(copyOf(p, 'docs/x.md')));
      rmSync(at(JOURNAL));
      const said = messageOf(await caught(rollbackPending(f.root, f.env)));
      expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md', UNUSABLE)) });
      expect(said).toContain(isCopy(p, 'docs/y.md'));
      expect(said).toContain(`${copyOf(p, 'docs/x.md')} is there, but isn't the copy izzy-ds made of docs/x.md`);
      expect([existsSync(at(copyOf(p, 'docs/x.md'))), read(copyOf(p, 'docs/y.md'))]).toEqual([true, 'y\n']);
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("a copy that can't be read: no file is changed, and it stays", async () => {
    const p = await stoppedAtTheSweep();
    chmodSync(at(copyOf(p, 'docs/x.md')), 0o000);
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md', UNUSABLE)) });
    expect(said).toContain(`${copyOf(p, 'docs/x.md')} is there, but izzy-ds can't read it`);
    chmodSync(at(copyOf(p, 'docs/x.md')), 0o600);
    expect(read(copyOf(p, 'docs/x.md'))).toBe('x\n');
  });

  it('a copy that goes once the first file is put back: every file is put back, from what was read before', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(JOURNAL));
    let gone = false;
    await stopAt(scope(), null, () => rollbackPending(f.root, f.env), (op, args) => {
      if (!gone && op === 'rename' && args[1]!.endsWith('.md')) {
        gone = true;
        for (const rel of ['docs/x.md', 'docs/y.md']) rmSync(at(copyOf(p, rel)), { force: true });
      }
      return false;
    });
    expect({ gone, files: files() }).toEqual({ gone: true, files: BEFORE });
  });

  it.each(['silent', 'from before the commit'])('the journal %s, every copy there: each copy is read once, and what was read decides and is written back', async (journal) => {
    const p = await plan();
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
    if (journal === 'silent') rmSync(at(JOURNAL));
    const reads: string[] = [];
    await stopAt(scope(), null, () => rollbackPending(f.root, f.env), (op, args) => {
      for (const rel of ['docs/x.md', 'docs/y.md']) if (op === 'open' && args[0]!.split(path.sep).join('/').endsWith(copyOf(p, rel))) reads.push(rel);
      return false;
    });
    expect({ reads: reads.sort(), files: files() }).toEqual({ reads: ['docs/x.md', 'docs/y.md'], files: BEFORE });
  });

  const note = (p: Plan) => `${stagingDir(p.digest)}/.izzy-ds/kept.txt`;
  it("killed once the copies' folder is marked kept: what a person wrote in the note since stays", async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(copyOf(p, 'docs/x.md')));
    rmSync(at(JOURNAL));
    const marks: When = (op, args) => op === 'rename' && args[1]!.endsWith('kept.txt');
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), marks)).stopped).toBe(true);
    const mine = `${read(note(p))}my notes\n`;
    writeFileSync(at(note(p)), mine);
    expect(messageOf(await caught(rollbackPending(f.root, f.env)))).toContain(says(p, 'docs/x.md'));
    expect(read(note(p))).toBe(mine);
  });

  it('killed once the listing is saved, and the note deleted since: the copies stay all the same', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(copyOf(p, 'docs/x.md')));
    rmSync(at(JOURNAL));
    const saves: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'pending.json' && !path.dirname(args[1]!).endsWith('.lock') && readFileSync(args[0]!, 'utf8').includes('"listed"');
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), saves)).stopped).toBe(true);
    rmSync(at(note(p)));
    expect(messageOf(await caught(rollbackPending(f.root, f.env)))).toContain(says(p, 'docs/x.md'));
    expect(read(copyOf(p, 'docs/y.md'))).toBe('y\n');
  });

  it.each(['silent', 'from before the commit'])('the staging folder gone as a whole, the journal %s: no file is changed, and the files are named', async (journal) => {
    const p = await plan();
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
    rmSync(at(stagingDir(p.digest)), { recursive: true });
    if (journal === 'silent') rmSync(at(JOURNAL));
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(2);
    expect({ files: files(), said: io.stderr.join('') }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, '', 'the copies izzy-ds made before it are gone')) });
    over();
  });

  it('the same for an apply that only made files: killed after its staging folder went, its journal lost', async () => {
    const p = await stoppedAtTheSweep(true, () => planned(f, draft('init', [STEPS[2]!])));
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(`the apply ${p.digest} may have been applied in full`);
    expect(said).toContain('so izzy-ds changed none of its files: docs/new.md;');
    expect(read('docs/new.md')).toBe('new\n');
    over();
  });

  it('the git command of the listing names its checkout, whoever reads it where: also when a later run says it again', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(copyOf(p, 'docs/x.md')));
    rmSync(at(JOURNAL));
    const command = `(git -C ${realpathSync.native(f.root)} status --ignored shows what is new or changed)`;
    const drops: When = (op, args) => op === 'unlink' && path.basename(args[0]!) === 'pending.json' && !path.dirname(args[0]!).endsWith('.lock');
    const first = fakeIO(f.root, f.env);
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyCommand({ rollback: true }, first), drops)).stopped).toBe(true);
    expect(first.stderr.join('')).toContain(command);
    const io = { ...fakeIO(realpathSync.native(tempDir('izzy-ds-elsewhere-')), f.env), findRoot: async () => f.root };
    expect(await applyCommand({ rollback: true }, io)).toBe(2);
    expect(io.stderr.join('')).toBe(first.stderr.join(''));
    expect(read(copyOf(p, 'docs/y.md'))).toBe('y\n');
  });

  it('the same with a journal from before the commit, which names it as pending', async () => {
    const p = await plan();
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
    rmSync(at(backupPath(p.digest, 'docs/x.md')));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md')) });
    expect((await loadJournal(f.root)).pending).toBeNull();
    over(true);
  });

  it("only the manifest's copy missing: the same", async () => {
    const manifest = { version: 1 as const, kit: '0.0.0', files: {}, blocks: {} };
    await saveManifest(f.root, manifest);
    const p = await stoppedAtTheSweep();
    const now = read('.izzy-ds/manifest.json');
    rmSync(at(backupPath(p.digest, '.izzy-ds/manifest.json')));
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), manifest: read('.izzy-ds/manifest.json'), said }).toEqual({ files: APPLIED, manifest: now, said: expect.stringContaining(says(p, '.izzy-ds/manifest.json')) });
    over(true);
  });

  it("the staging folder replaced by another: none of its copies counts, so no file is changed, and that folder stays", async () => {
    const p = await stoppedAtTheSweep();
    const staging = at(stagingDir(p.digest));
    renameSync(staging, `${staging}-was`);
    cpSync(`${staging}-was`, staging, { recursive: true });
    rmSync(`${staging}-was`, { recursive: true });
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md, docs/y.md', UNUSABLE)) });
    expect({ staging: existsSync(staging), record: existsSync(pendingRecordPath(f.env)) }).toEqual({ staging: true, record: false });
    // nothing in it is called a copy, and nothing is written in it
    expect(said).not.toContain('the copies that are left stay');
    expect(existsSync(at(`${stagingDir(p.digest)}/.izzy-ds/kept.txt`))).toBe(false);
  });

  // issue #234's rule: a remove is undone as far as its copies go, and each file without one is listed
  it('a remove, with one copy gone: undone as far as its copies go, and the file without one is listed', async () => {
    const [a, b] = ['.claude/skills/izzy-ds/SKILL.md', '.claude/skills/izzy-ds/more.md'];
    for (const rel of [a, b]) await writeRepoFile(f.root, rel, 'kit\n');
    const kit = { digest: sha256('kit\n'), source: null };
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [a]: kit, [b]: kit }, blocks: {} });
    const p = await planned(f, draft('remove', [a, b].map((rel): ApplyStep => ({ kind: 'delete', path: rel, digest: kit.digest, description: 'retired' })), { drafted: await draftedState(f.root) }));
    const sweeps: When = (op, args) => op === 'rm' && args[0]!.endsWith(path.basename(stagingDir(p.digest)));
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p, { consented: true })), sweeps)).stopped).toBe(true);
    rmSync(at(backupPath(p.digest, a)));
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: [read(a), read(b)], said }).toEqual({ files: [null, 'kit\n'], said: expect.stringContaining(`${a}: `) });
  });

  it('its commit mark saved, the journal silent and every copy there: all of it is undone', async () => {
    await stoppedAtTheSweep();
    rmSync(at(JOURNAL));
    expect(await caught(rollbackPending(f.root, f.env))).toEqual(expect.arrayContaining(['docs/x.md', 'docs/y.md']));
    expect(files()).toEqual(BEFORE);
    over();
  });

  it('no commit mark, so never committed, and a copy missing: undone, and the file without a copy is listed', async () => {
    const p = await plan();
    const third: When = (op, args) => op === 'rename' && args[1]!.endsWith('new.md');
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p)), third)).stopped).toBe(true);
    rmSync(at(backupPath(p.digest, 'docs/x.md')));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: ['x2\n', 'y\n', null], said: expect.stringContaining('docs/x.md: its copy from before the apply is gone') });
    over();
  });
});
