import fs, { existsSync, readFileSync } from 'node:fs';
import { rename, rm, symlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { PlanError, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';
import { cliAt } from './helpers/printed.js';

// Task 3, round 4 (task-3-round4.md). Every repo, link, plan and file below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const failingRun: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const editGuide: ApplyStep = { kind: 'integrate', path: 'docs/guide.md', before: 'docs guide\n', after: 'edited\n', description: 'edit' };
const LINKED = /^\.izzy-ds\/[^ ]+ is a link to .+; restore it, then run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback$/;

// A transaction killed after its first step: docs/guide.md edited, the journal's pending on disk.
async function crashed() {
  await writeRepoFile(f.root, 'docs/guide.md', 'docs guide\n');
  const plan = await planned(f, draft('init', [editGuide]));
  await beginTransaction(f.root, plan, f.env);
  await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
  return plan;
}

describe.skipIf(process.platform === 'win32')('row 1: a state file under .izzy-ds that is a link is refused before it is read', () => {
  it('a linked journal.json: apply and --rollback refuse and change nothing; once it is back, --rollback restores', async () => {
    const plan = await crashed();
    await writeRepoFile(f.root, '.github/journal.json', JSON.stringify({ version: 1, entries: [], pending: null }) + '\n'); // what the link leads to
    await rename(path.join(f.root, '.izzy-ds/journal.json'), path.join(f.root, '.izzy-ds/journal-aside.json'));
    await symlink('../.github/journal.json', path.join(f.root, '.izzy-ds/journal.json'));
    const before = await readTree(f.root);
    const record = readFileSync(pendingRecordPath(f.env), 'utf8');
    for (const attempt of [() => applyPlan(f.root, applyOpts(f, plan)), () => rollbackPending(f.root, f.env)]) {
      const err = await attempt().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect(err).toMatchObject({ code: 'ownership', message: expect.stringMatching(LINKED) });
      expect((err as Error).message.startsWith('.izzy-ds/journal.json is a link to')).toBe(true);
    }
    expect(await readTree(f.root)).toEqual(before);
    expect(readFileSync(pendingRecordPath(f.env), 'utf8')).toBe(record);
    await rm(path.join(f.root, '.izzy-ds/journal.json'));
    await rename(path.join(f.root, '.izzy-ds/journal-aside.json'), path.join(f.root, '.izzy-ds/journal.json'));
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/guide.md']);
    expect(readFileSync(path.join(f.root, 'docs/guide.md'), 'utf8')).toBe('docs guide\n');
  });

  it('a linked plan.json is refused before the plan is read', async () => {
    await writeRepoFile(f.root, 'docs/guide.md', 'docs guide\n');
    const plan = await planned(f, draft('init', [editGuide]));
    await rename(path.join(f.root, '.izzy-ds/plan.json'), path.join(f.root, 'plan-elsewhere.json'));
    await symlink('../plan-elsewhere.json', path.join(f.root, '.izzy-ds/plan.json'));
    const before = await readTree(f.root);
    const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    expect(err).toMatchObject({ name: 'PlanError', code: 'ownership', message: expect.stringMatching(/^\.izzy-ds\/plan\.json is a link to /) });
    expect(await readTree(f.root)).toEqual(before);
  });

  // Round 12, row 2 changes the outcome: after a stop, --rollback never refuses over a copy. The link is still never read
  // through; the file it would have restored is kept as the apply left it, listed with the reason, and the rollback finishes.
  it('a staging copy that is a link is never read through, even one leading to the same bytes: the file is kept with the reason', async () => {
    const plan = await crashed();
    const copy = `${stagingDir(plan.digest)}/docs/guide.md`;
    await writeRepoFile(f.root, 'elsewhere/guide.md', 'docs guide\n');
    await rm(path.join(f.root, copy));
    await symlink(path.relative(path.dirname(path.join(f.root, copy)), path.join(f.root, 'elsewhere/guide.md')), path.join(f.root, copy));
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect((err as Error).message).toBe(
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/guide.md: its copy from before the apply changed; izzy-ds left it as it is.",
    );
    expect(readFileSync(path.join(f.root, 'docs/guide.md'), 'utf8')).toBe('edited\n');
    expect(readFileSync(path.join(f.root, 'elsewhere/guide.md'), 'utf8')).toBe('docs guide\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('row 3: a folder the apply created is checked segment by segment at restore', () => {
  it("a created café/ swapped for a link to its NFD-named sibling deletes nothing of the team's (Linux)", async (ctx) => {
    const nfc = 'café';
    const nfd = 'café';
    await writeRepoFile(f.root, `${nfd}/new.md`, "the team's file\n");
    if (existsSync(path.join(f.root, nfc))) ctx.skip(); // this volume treats both spellings as one name (APFS, HFS+)
    const plan = await planned(f, draft('init', [{ kind: 'create', path: `${nfc}/new.md`, contents: 'new\n', owner: 'project' }, failingRun], { packageManager: 'npm' }));
    const swap = fakeRunner(async () => {
      await rm(path.join(f.root, nfc), { recursive: true });
      await symlink(nfd, path.join(f.root, nfc));
      return 1;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swap.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect(readFileSync(path.join(f.root, nfd, 'new.md'), 'utf8')).toBe("the team's file\n");
    expect((err as Error).message).toContain(`${nfc}/new.md:`);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
  });
});

describe('row 5: a failed final journal save never records the plan as applied over a rolled-back tree', () => {
  // Fails, with ENOSPC (writeFileSafe's rename into place), each journal save the predicate picks: it is given the
  // journal being saved and the saves made so far (failed ones included), so a save is picked by what it holds,
  // not by how many saves a build happens to make before it.
  type Saved = { entries: { id: string }[]; pending: { rollingBack?: boolean } | null };
  async function withFailingJournalSaves<T>(fail: (journal: Saved, before: readonly Saved[]) => boolean, run: () => Promise<T>): Promise<T> {
    const fsp = fs.promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    const saves: Saved[] = [];
    fsp.rename = async (from, to) => {
      if (String(to).endsWith(`${path.sep}.izzy-ds${path.sep}journal.json`)) {
        const journal = JSON.parse(readFileSync(from, 'utf8')) as Saved;
        const picked = fail(journal, saves);
        saves.push(journal);
        if (picked) throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
      }
      return real(from, to);
    };
    syncBuiltinESMExports();
    try {
      return await run();
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
  }
  // the final save: the plan recorded as applied, nothing pending
  const finalSave = (digest: string) => (j: Saved) => j.pending === null && j.entries.some((e) => e.id === digest);
  // the rollback's save: nothing pending, after a rolling-back mark was saved
  const rollbackSave = (j: Saved, before: readonly Saved[]) => j.pending === null && before.some((b) => b.pending?.rollingBack === true);
  // a journal that exists before (an earlier plan applied), so the rollback saves it rather than removing it
  async function second() {
    const first = await planned(f, draft('init', [{ kind: 'create', path: 'docs/first.md', contents: 'first\n', owner: 'project' }]));
    await applyPlan(f.root, applyOpts(f, first));
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    return planned(f, draft('init', [{ kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit' }], { phase: 'second' }));
  }

  it('the final save fails: the rollback runs on the journal on disk, and the plan is not recorded as applied', async () => {
    const plan = await second();
    // the step's checkpoint is staging's progress file (A2-14), so the journal saves are: the pending, the final save
    // (fails), the rolling-back mark, the rollback's save. The final one is picked by content, whatever its number.
    const err = await withFailingJournalSaves(finalSave(plan.digest), () => applyPlan(f.root, applyOpts(f, plan))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a\n');
    const journal = await loadJournal(f.root);
    expect(journal.entries.map((e) => e.id)).not.toContain(plan.digest);
    expect(journal.pending).toBeNull();
  });

  it("the rollback's save fails too: it says so, keeps pending rolling back on disk, and --rollback finishes", async () => {
    const plan = await second();
    const isFinal = finalSave(plan.digest);
    const err = await withFailingJournalSaves(
      (j, before) => isFinal(j) || rollbackSave(j, before),
      () => applyPlan(f.root, applyOpts(f, plan)),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    // round 5, row 4: the whole message, so the branch that keeps it (and not "rolling back failed too") is held
    expect((err as Error).message).toBe(
      "recording the applied plan failed: ENOSPC: no space left on device, rename; rolling back finished, but the journal couldn't be saved " +
        `(ENOSPC: no space left on device, rename); run ${cliAt(f.root)} apply --rollback`,
    );
    expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a\n');
    const journal = await loadJournal(f.root);
    expect(journal.entries.map((e) => e.id)).not.toContain(plan.digest);
    expect(journal.pending?.rollingBack).toBe(true);
    await rollbackPending(f.root, f.env);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});
