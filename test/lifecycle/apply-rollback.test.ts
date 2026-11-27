import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

// Security review I-3, M-1 and M-2: a rollback restores every path it can, the manifest too, and leaves no debris.
// Every repo, link, plan and file below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const read = (p: string) => readFileSync(path.join(f.root, p), 'utf8');
const failingRun = { kind: 'run' as const, command: ['npm', 'install'], description: 'install' };

describe.skipIf(process.platform === 'win32')('I-3: a rollback goes on past a path it can no longer reach', () => {
  it("lists a created file whose folder now leads out of the repo as left, and restores everything else", async () => {
    await writeRepoFile(f.root, 'src/a.md', 'a\n');
    const plan = await planned(
      f,
      draft(
        'init',
        [
          { kind: 'create', path: 'docs/new.md', contents: 'new\n', owner: 'project' },
          { kind: 'integrate', path: 'src/a.md', before: 'a\n', after: 'a2\n', description: 'change' },
          failingRun,
        ],
        { packageManager: 'npm' },
      ),
    );
    const outside = path.join(f.home, 'outside');
    await mkdir(outside);
    const run = fakeRunner(async () => {
      await rm(path.join(f.root, 'docs'), { recursive: true });
      await symlink(outside, path.join(f.root, 'docs'));
      return 1;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).restored).toEqual(['src/a.md']);
    expect((err as Error).message).not.toContain('rolling back failed');
    expect(read('src/a.md')).toBe('a\n');
    expect(readdirSync(outside)).toEqual([]); // nothing written or removed outside the repo
    // round 3, row 6: a created file the record lists is never skipped silently: it is left, with the reason, and
    // pending is kept, so --rollback finishes once the link is gone
    expect((err as Error).message).toContain('docs/new.md:');
    expect((err as Error).message).toContain('the symlink docs');
    expect((await loadJournal(f.root)).pending).not.toBeNull();
  });

  it('restores the rest, keeps pending for the path it left, names the link, and finishes on --rollback once it is fixed', async () => {
    await writeRepoFile(f.root, 'docs/existing.md', 'docs\n');
    await writeRepoFile(f.root, 'src/a.md', 'a\n');
    const plan = await planned(
      f,
      draft(
        'init',
        [
          { kind: 'integrate', path: 'docs/existing.md', before: 'docs\n', after: 'docs2\n', description: 'change' },
          { kind: 'integrate', path: 'src/a.md', before: 'a\n', after: 'a2\n', description: 'change' },
          failingRun,
        ],
        { packageManager: 'npm' },
      ),
    );
    const outside = path.join(f.home, 'outside');
    await mkdir(outside);
    const run = fakeRunner(async () => {
      await rename(path.join(f.root, 'docs'), path.join(f.root, 'docs-aside'));
      await symlink(outside, path.join(f.root, 'docs'));
      return 1;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).restored).toEqual(['src/a.md']);
    expect((err as Error).message).toContain('docs/existing.md');
    expect((err as Error).message).toContain('the symlink docs');
    expect((err as Error).message).not.toContain('src/a.md:');
    expect(read('src/a.md')).toBe('a\n');
    expect((await loadJournal(f.root)).pending).not.toBeNull(); // the copies stay, so --rollback can finish
    expect(readdirSync(outside)).toEqual([]);

    await rm(path.join(f.root, 'docs'));
    await rename(path.join(f.root, 'docs-aside'), path.join(f.root, 'docs'));
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/existing.md']);
    expect(read('docs/existing.md')).toBe('docs\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});

describe('M-1: the manifest is staged with the files and restored by a rollback', () => {
  let undo: () => void = () => undefined;
  beforeEach(() => void (undo = selfReadsAsDead())); // the stopped run's lock reads as a killed run's
  afterEach(() => undo());
  // Codex re-check 3 (S2-2): the manifest the commit saves is the apply's own once every step is checkpointed, so each stop
  // here is a real apply's, stopped right after its manifest save (before the journal entry), as after a kill
  const afterManifestSave = (plan: { digest: string }, before: string | null) => (op: string, a: readonly string[]) =>
    op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', JOURNAL_PATH)) && (existsSync(path.join(f.root, MANIFEST_PATH)) ? read(MANIFEST_PATH) : null) !== before;
  const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];

  it('restores the manifest after a kill right after saveManifest', async () => {
    await writeRepoFile(f.root, '.claude/skills/izzy-ds/old.md', 'old\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { '.claude/skills/izzy-ds/old.md': { digest: sha256('old\n'), source: null } }, blocks: {} });
    const original = read(MANIFEST_PATH);
    const plan = await planned(f, draft('update', [{ kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit', source: 'skills/izzy-ds/SKILL.md' }]));
    const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), afterManifestSave(plan, original));
    expect(stop.stopped).toBe(true); // killed here, before the journal entry
    expect(read(MANIFEST_PATH)).not.toBe(original);
    expect(await rollbackPending(f.root, f.env)).toContain('.claude/skills/izzy-ds/SKILL.md');
    expect(read(MANIFEST_PATH)).toBe(original);
    expect(existsSync(path.join(f.root, '.claude/skills/izzy-ds/SKILL.md'))).toBe(false);
  });

  it('removes a manifest the plan created when it rolls back', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit' }]));
    const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), afterManifestSave(plan, null));
    expect(stop.stopped).toBe(true);
    expect(existsSync(path.join(f.root, MANIFEST_PATH))).toBe(true);
    await rollbackPending(f.root, f.env);
    expect(existsSync(path.join(f.root, MANIFEST_PATH))).toBe(false);
  });
});

describe('M-2: no debris after a rollback or a resume', () => {
  it("a rollback removes temp files and the empty folders the plan created", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(
      f,
      draft('init', [
        { kind: 'create', path: 'deep/a/b/new.md', contents: 'new\n', owner: 'project' },
        { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'change' },
      ]),
    );
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    // a killed run's temp files: the apply's own, by the names it derives (round 7, row 4), and one in izzy-ds's own folder
    await writeRepoFile(f.root, `docs/${tempNameFor(plan.digest, 'file', 'docs/x.md')}`, 'x2\n');
    await writeRepoFile(f.root, `deep/a/b/${tempNameFor(plan.digest, 'file', 'deep/a/b/new.md')}`, 'half\n');
    // izzy-ds's own: the journal's and the manifest's, by the names the apply derives too (round 8, row 6)
    const own = [JOURNAL_PATH, MANIFEST_PATH].map((p) => tempNameFor(plan.digest, 'file', p));
    for (const t of own) await writeRepoFile(f.root, `.izzy-ds/${t}`, '{}\n');
    await rollbackPending(f.root, f.env);
    expect(existsSync(path.join(f.root, 'deep'))).toBe(false);
    expect(readdirSync(path.join(f.root, 'docs'))).toEqual(['x.md']);
    expect(read('docs/x.md')).toBe('x\n');
    for (const t of own) expect(existsSync(path.join(f.root, '.izzy-ds', t))).toBe(false);
  });

  it('keeps a folder the plan created once something else is in it', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'deep/new.md', contents: 'new\n', owner: 'project' }]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    await writeRepoFile(f.root, 'deep/team.md', 'written meanwhile\n');
    await rollbackPending(f.root, f.env);
    expect(readdirSync(path.join(f.root, 'deep'))).toEqual(['team.md']);
  });

  it('a resume removes the temp files a killed run left', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(
      f,
      draft('init', [
        { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'change' },
        { kind: 'create', path: 'docs/y.md', contents: 'y\n', owner: 'project' },
      ]),
    );
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    await writeRepoFile(f.root, `docs/${tempNameFor(plan.digest, 'file', 'docs/y.md')}`, 'y\n');
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(readdirSync(path.join(f.root, 'docs')).sort()).toEqual(['x.md', 'y.md']);
  });
});
