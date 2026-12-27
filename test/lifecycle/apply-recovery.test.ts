// What a stop leaves the next run to know (issues #314, #309, #300). Every repo, plan and file here is a test input.
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  const savesListing: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'pending.json' && !path.dirname(args[1]!).endsWith('.lock') && readFileSync(args[0]!, 'utf8').includes('"listed"');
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
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), savesListing)).stopped).toBe(true);
    rmSync(at(note(p)));
    const again = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(again).toContain(says(p, 'docs/x.md'));
    expect(read(copyOf(p, 'docs/y.md'))).toBe('y\n');
    // the note is there again before the record goes: without it the next command takes the folder for an apply whose record was lost
    expect(read(note(p))).toBe(`${again}\n`);
    const next = await planned(f, draft('init', [{ kind: 'create', path: 'docs/next.md', contents: 'next\n', owner: 'project' }]));
    expect(await applyPlan(f.root, applyOpts(f, next))).toMatchObject({ status: 'applied' });
    const back = fakeIO(f.root, f.env);
    expect({ code: await applyCommand({ rollback: true }, back), said: [...back.stdout, ...back.stderr].join('') }).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
    expect(read(copyOf(p, 'docs/y.md'))).toBe('y\n');
  });

  it('killed once the listing is saved: a note with a person\'s words in it stays as it is', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(copyOf(p, 'docs/x.md')));
    rmSync(at(JOURNAL));
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), savesListing)).stopped).toBe(true);
    writeFileSync(at(note(p)), 'my notes\n');
    expect(messageOf(await caught(rollbackPending(f.root, f.env)))).toContain(says(p, 'docs/x.md'));
    expect(read(note(p))).toBe('my notes\n');
  });

  it('killed once the listing is saved, and a folder at the place of the note: the record stays until the note can be written', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(copyOf(p, 'docs/x.md')));
    rmSync(at(JOURNAL));
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), savesListing)).stopped).toBe(true);
    rmSync(at(note(p)));
    mkdirSync(at(note(p)));
    expect(await caught(rollbackPending(f.root, f.env))).toBeInstanceOf(Error);
    expect(existsSync(pendingRecordPath(f.env))).toBe(true);
    rmSync(at(note(p)), { recursive: true });
    expect(messageOf(await caught(rollbackPending(f.root, f.env)))).toContain(says(p, 'docs/x.md'));
    over(true);
  });

  it.skipIf(process.platform === 'win32')('killed once the listing is saved, and a link put where the note goes: nothing is written through it, and the listing is said', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(copyOf(p, 'docs/x.md')));
    rmSync(at(JOURNAL));
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), savesListing)).stopped).toBe(true);
    const elsewhere = tempDir('izzy-ds-elsewhere-');
    rmSync(path.dirname(at(note(p))), { recursive: true });
    symlinkSync(elsewhere, path.dirname(at(note(p))));
    expect(messageOf(await caught(rollbackPending(f.root, f.env)))).toContain(says(p, 'docs/x.md'));
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it.each(['silent', 'from before the commit'])('the staging folder gone as a whole, the journal %s: no file is changed, and the files are named', async (journal) => {
    const p = await plan();
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
    rmSync(at(stagingDir(p.digest)), { recursive: true });
    if (journal === 'silent') rmSync(at(JOURNAL));
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(2);
    expect({ files: files(), said: io.stderr.join('') }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md, docs/y.md', 'the copies izzy-ds made before it are gone')) });
    expect(io.stderr.join('')).toContain('to undo it, delete the files it created (docs/new.md) and bring the others back as they were before it (git');
    over();
  });

  it('the staging folder gone as a whole, a manifest replaced by the apply among what it held: the listing names the manifest too', async () => {
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: {}, blocks: {} });
    const p = await stoppedAtTheSweep(true);
    rmSync(at(JOURNAL));
    const now = read('.izzy-ds/manifest.json');
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), manifest: read('.izzy-ds/manifest.json'), said }).toEqual({ files: APPLIED, manifest: now, said: expect.stringContaining(says(p, '.izzy-ds/manifest.json, docs/x.md, docs/y.md', 'the copies izzy-ds made before it are gone')) });
    over();
  });

  it('an apply that created no file: the listing speaks of no created one', async () => {
    const p = await stoppedAtTheSweep(true, async () => {
      await plan();
      return planned(f, draft('init', STEPS.slice(0, 2)));
    });
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(`the apply ${p.digest} may have been applied in full`);
    expect(said).toContain('to undo it, bring those files back as they were before it (git');
    expect(said).not.toContain('it created');
  });

  const creates = () => planned(f, draft('init', [STEPS[2]!]));
  const privateNotes = () => readdirSync(path.dirname(pendingRecordPath(f.env))).filter((n) => /^progress-.*\.json$/.test(n));

  // no copy was made, so none is missing: the checkpoint in the per-user folder says what the apply wrote (review 2 of #335)
  it.each(['silent', 'from before the commit'])('an apply that only made files, its staging folder gone, the journal %s: undone whole', async (journal) => {
    const p = await creates();
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
    expect([read('docs/new.md'), privateNotes().length]).toEqual(['new\n', 1]);
    rmSync(at(stagingDir(p.digest)), { recursive: true });
    if (journal === 'silent') rmSync(at(JOURNAL));
    const io = fakeIO(f.root, f.env);
    expect({ code: await applyCommand({ rollback: true }, io), said: io.stderr.join('') }).toEqual({ code: 0, said: '' });
    expect(io.stdout.join('')).toContain('  docs/new.md\n');
    expect({ file: read('docs/new.md'), manifest: read('.izzy-ds/manifest.json'), notes: privateNotes() }).toEqual({ file: null, manifest: null, notes: [] });
    expect((await loadJournal(f.root)).pending).toBeNull();
    over();
  });

  it('the same once the clean-up had taken the staging folder, and the journal was lost', async () => {
    await stoppedAtTheSweep(true, creates);
    rmSync(at(JOURNAL));
    expect((await rollbackPending(f.root, f.env)).sort()).toEqual(['.izzy-ds/manifest.json', 'docs/new.md']);
    expect([read('docs/new.md'), read('.izzy-ds/manifest.json')]).toEqual([null, null]);
    over();
  });

  it('an apply that only made files, and wrote over the manifest, whose copy is gone: listed, the manifest with what to bring back', async () => {
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: {}, blocks: {} });
    const p = await stoppedAtTheSweep(true, creates);
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain('the copies izzy-ds made before it are gone (of .izzy-ds/manifest.json), so izzy-ds changed none of its files: docs/new.md;');
    expect(said).toContain('delete the files it created (docs/new.md) and bring the others back as they were before it');
    expect(read('docs/new.md')).toBe('new\n');
    expect(said).toContain(p.digest);
  });

  it('a record with no copy of a file that existed: that file is never said to be created', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(JOURNAL));
    const file = pendingRecordPath(f.env);
    const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { backups: Record<string, string | null> }> };
    for (const r of Object.values(all.transactions)) r.backups['docs/x.md'] = null; // test input: a record izzy-ds never writes
    writeFileSync(file, JSON.stringify(all));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(says(p, 'docs/x.md', UNUSABLE));
    expect(said).toContain('delete the files it created (docs/new.md) and bring');
  });

  it('its checkpoint gone with the staging folder: nothing says which file it wrote, so none is changed, not even the manifest', async () => {
    const p = await stoppedAtTheSweep(true, creates);
    rmSync(at(JOURNAL));
    for (const n of privateNotes()) rmSync(path.join(path.dirname(pendingRecordPath(f.env)), n));
    const manifest = read('.izzy-ds/manifest.json');
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(`the apply ${p.digest} may have been applied in full, but ${JOURNAL} doesn't list it, and the folder izzy-ds kept for it (${stagingDir(p.digest)}) is gone, so izzy-ds changed none of its files: docs/new.md;`);
    expect(said).toContain('to undo it, delete the files it created (docs/new.md) (git');
    expect([read('docs/new.md'), read('.izzy-ds/manifest.json')]).toEqual(['new\n', manifest]);
    over();
  });

  it('its checkpoint gone with the staging folder, and a file a command of it wrote over, as its record says: that one is not undone alone', async () => {
    const OTHER = 'docs/other.md';
    const p = await planned(f, draft('init', [STEPS[2]!, { kind: 'create', path: OTHER, contents: 'other\n', owner: 'project' }, { kind: 'run', command: ['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude', '--scope=project'], description: 'install impeccable' }]));
    const runner = async () => (await writeRepoFile(f.root, 'docs/new.md', 'built\n'), { code: 0, stderr: '' }); // test input
    const swept: When = (op, args) => op === 'rm' && args[0]!.endsWith(path.basename(stagingDir(p.digest)));
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p, { consented: true, runner })), swept);
    expect(stop.stopped, JSON.stringify(stop.end !== undefined && 'error' in stop.end ? String(stop.end.error) : stop.end)).toBe(true);
    rmSync(at(JOURNAL));
    for (const n of privateNotes()) rmSync(path.join(path.dirname(pendingRecordPath(f.env)), n));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect([read('docs/new.md'), read(OTHER)]).toEqual(['built\n', 'other\n']);
    expect(said).toContain(`is gone, so izzy-ds changed none of its files: docs/new.md, ${OTHER};`);
  });

  it('its checkpoint gone, and another folder at the place of the staging folder: that one is not called gone, and the file is kept with the reason, as before', async () => {
    const p = await stoppedAtTheSweep(true, creates);
    rmSync(at(JOURNAL));
    for (const n of privateNotes()) rmSync(path.join(path.dirname(pendingRecordPath(f.env)), n));
    mkdirSync(at(stagingDir(p.digest)), { recursive: true });
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain("docs/new.md: izzy-ds can't tell whether the apply wrote it or someone else did");
    expect(said).not.toContain('is gone, so izzy-ds changed none');
    expect(read('docs/new.md')).toBe('new\n');
  });

  // a read-only input is never put back unless a command of the apply changed it, so its copy decides nothing
  describe('a file the plan only reads', () => {
    const READ = 'src/read.md';
    const reading = async () => {
      await plan();
      await writeRepoFile(f.root, READ, 'mine\n');
      return planned(f, draft('init', STEPS, { reads: [READ] }));
    };
    it.each<[string, (copy: string) => void]>([
      ['holds other bytes', (c) => writeFileSync(c, 'other\n')],
      ['is gone', (c) => rmSync(c)],
    ])('its copy %s: every file is put back', async (_, spoil) => {
      const p = await reading();
      expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
      expect([files(), read(copyOf(p, READ))]).toEqual([APPLIED, 'mine\n']);
      spoil(at(copyOf(p, READ)));
      const io = fakeIO(f.root, f.env);
      expect({ code: await applyCommand({ rollback: true }, io), said: io.stderr.join('') }).toEqual({ code: 0, said: '' });
      expect([files(), read(READ), read('.izzy-ds/manifest.json')]).toEqual([BEFORE, 'mine\n', null]);
      over();
    });

    it("its copy holds other bytes and another file's is gone: the listing says which one izzy-ds needed, and doesn't call the other its copy", async () => {
      const p = await reading();
      expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
      writeFileSync(at(copyOf(p, READ)), 'other\n');
      rmSync(at(copyOf(p, 'docs/x.md')));
      const said = messageOf(await caught(rollbackPending(f.root, f.env)));
      expect(said).toContain(says(p, 'docs/x.md'));
      expect(said).toContain(`${copyOf(p, READ)} is there, but isn't the copy izzy-ds made of ${READ}`);
      expect(said).not.toContain(isCopy(p, READ));
    });

    it('the staging folder gone: the listing names no missing copy of it', async () => {
      const p = await reading();
      expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
      rmSync(at(stagingDir(p.digest)), { recursive: true });
      const said = messageOf(await caught(rollbackPending(f.root, f.env)));
      expect(said).toContain(says(p, 'docs/x.md, docs/y.md', 'the copies izzy-ds made before it are gone'));
      expect(said).not.toContain(READ);
      expect(files()).toEqual(APPLIED);
    });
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
