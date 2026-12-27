// What a stop leaves the next run to know (issues #314, #309, #300). Every repo, plan and file here is a test input.
import { cpSync, existsSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import { draftedState } from '../../src/lifecycle/plan/plan-file.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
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
  const stoppedAtTheSweep = async () => {
    const p = await plan();
    const sweeps: When = (op, args) => op === 'rm' && args[0]!.endsWith(path.basename(stagingDir(p.digest)));
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), sweeps)).stopped).toBe(true);
    expect(files()).toEqual(APPLIED);
    return p;
  };

  const says = (p: Plan, went: string) =>
    `the apply ${p.digest} may have been applied in full, but ${JOURNAL} doesn't list it, and some of the copies izzy-ds made before it are gone (of ${went}), ` +
    `so izzy-ds changed none of its files: ${[...FILES].sort().join(', ')}; izzy-ds no longer counts it as pending`;
  const over = () => {
    expect({ staging: existsSync(at('.izzy-ds/staging')), record: existsSync(pendingRecordPath(f.env)) }).toEqual({ staging: false, record: false });
  };

  it('its commit mark saved, the journal silent and a copy missing: no file is changed, and the rollback says so and names the file', async () => {
    const p = await stoppedAtTheSweep();
    rmSync(at(backupPath(p.digest, 'docs/x.md')));
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md')) });
    over();
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
  });

  it('the same with a journal from before the commit, which names it as pending', async () => {
    const p = await plan();
    const listed: When = (op, args) => op === 'rename' && path.basename(args[1]!) === 'journal.json' && !readFileSync(args[0]!, 'utf8').includes('"pending": {');
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, p)), listed)).stopped).toBe(true);
    rmSync(at(backupPath(p.digest, 'docs/x.md')));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md')) });
    expect((await loadJournal(f.root)).pending).toBeNull();
    over();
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
    over();
  });

  it("the staging folder replaced by another: none of its copies counts, so no file is changed, and that folder stays", async () => {
    const p = await stoppedAtTheSweep();
    const staging = at(stagingDir(p.digest));
    renameSync(staging, `${staging}-was`);
    cpSync(`${staging}-was`, staging, { recursive: true });
    rmSync(`${staging}-was`, { recursive: true });
    rmSync(at(JOURNAL));
    const said = messageOf(await caught(rollbackPending(f.root, f.env)));
    expect({ files: files(), said }).toEqual({ files: APPLIED, said: expect.stringContaining(says(p, 'docs/x.md, docs/y.md')) });
    expect({ staging: existsSync(staging), record: existsSync(pendingRecordPath(f.env)) }).toEqual({ staging: true, record: false });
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
