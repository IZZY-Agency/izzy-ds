import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir, tempNameFor } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { ensureUserStateDir, userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { readTreeAndFolders as readTree } from './helpers/tree.js';
import { cliAt } from './helpers/printed.js';
import { installKit } from './helpers/install-kit.js';
import { saveJournal } from './helpers/journal.js';

// Task 3, round 13 (task-3-round13.md), the round-12 re-reviewer's findings (r12-review/findings.md in the ledger). Every
// repo, folder, plan, record and file below is a test input. Row 1: a transaction records who began it (the uid and the
// per-user folder holding its record), and any other run is told the one way out that reaches that record. Here "another
// run" is the same uid with another per-user folder (XDG_CONFIG_HOME); other uids, root and sudo run as real root in
// apply-sudo.test.ts. Row 2: a run never sweeps a staging folder another run began. Row 3: while a per-user record alone
// holds a transaction, apply and planning name only `izzy-ds apply --rollback`. Row 6: tests for the surviving mutants.
let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
});
afterEach(async () => {
  undo();
  await dropFixture(f);
});
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const editY: ApplyStep = { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const outcome = (p: Promise<unknown>) => p.then((r) => r, (e: Error) => e);
const message = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const pending = async () => (await loadJournal(f.root)).pending;
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const sorted = (r: unknown) => [...(r as string[])].sort();
const me = process.getuid?.() ?? -1;
const posix = process.platform !== 'win32' && process.getuid !== undefined;
// the per-user record renamed into place (not the copy staged inside its lock folder)
const recordSaved = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith(`${path.sep}izzy-ds${path.sep}pending.json`);

// Another run's per-user folder: the same uid, another XDG_CONFIG_HOME.
const otherEnv = () => ({ XDG_CONFIG_HOME: path.join(f.home, 'other') });
const as = (env: NodeJS.ProcessEnv): Fixture => ({ ...f, env });
// The per-user folder as a transaction records it: its parent's real path, then `izzy-ds`.
const stateOf = (env: NodeJS.ProcessEnv) => path.join(realpathSync.native(path.dirname(userStateDir(env))), 'izzy-ds');
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
// Row 1(b)'s refusal: `subject`, the recorded folder, and its way out (null: the folder isn't here)
// round 14, row 9: a folder that isn't here gets the way out by hand too; round 15, row 4: as numbered steps, with exact paths
// (here for stoppedTwoSteps: docs/x.md edited, docs/new/a.md made)
// Round 16: where the record can't be reached, the second way out is --adopt, never steps by hand.
const ADOPT = () => `if that run, container or machine is gone for good, run ${cliAt(f.root)} apply --rollback --adopt`;
const notYours = (subject: string, id: string, dir: string, way: string | null) =>
  `${subject} (${id}) that uid ${me} began, with its record in ${dir}${way === null ? ", which isn't here" : ''}; izzy-ds finishes a transaction only as the ` +
  `uid that began it, from that record, so nothing was changed: ${way === null ? `${ELSEWHERE}; ${ADOPT()}` : `${way}; ${ELSEWHERE}`}`;
const inJournal = `${JOURNAL_PATH} records an apply in progress`;
const inStaging = (id: string) => `${stagingDir(id)} holds an apply in progress`;
const wayOut = (dir: string) => `run env XDG_CONFIG_HOME=${path.dirname(dir)} ${cliAt(f.root)} apply --rollback`;
const stoppedApply = (plan: Plan) => `the apply ${plan.digest} stopped before it finished; run ${cliAt(f.root)} apply --rollback`;
const unfinished = (plan: Plan) => `the rollback of the apply ${plan.digest} stopped before it finished; run ${cliAt(f.root)} apply --rollback`;

// A run stopped after its first `n` steps wrote, before the journal recorded them done.
async function stoppedAfter(plan: Plan, n: number, env: NodeJS.ProcessEnv = f.env): Promise<void> {
  await beginTransaction(f.root, plan, env);
  for (let i = 0; i < n; i++) await applyStepAt(f.root, plan, i, applyOpts(as(env), plan));
}
// docs/x.md edited and docs/new/a.md made by a run stopped after both steps
async function stoppedTwoSteps(): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned(f, draft('init', [editX, createA]));
  await stoppedAfter(plan, 2);
  return plan;
}
// every way a run starts: an apply, a --rollback, and a planning run
const everyRun = (env: NodeJS.ProcessEnv) => [
  () => applyPlan(f.root, applyOpts(as(env), JSON.parse(read('.izzy-ds/plan.json')!) as Plan)),
  () => rollbackPending(f.root, env),
  () => planned(as(env), draft('init', [editY], { phase: 'another' })),
];

describe.skipIf(!posix)('row 1(a): begin records who began the transaction, in the journal and in owner.json', () => {
  it('the uid and the per-user folder holding its record (its parent resolved, its own name as spelled)', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await beginTransaction(f.root, plan, f.env);
    const p = (await pending()) as { uid?: number; stateDir?: string } | null;
    expect([p?.uid, p?.stateDir]).toEqual([me, stateOf(f.env)]);
    // round 14, row 3: with the user's name and gid; round 15, row 3: with the per-user folder's identity, and round 16, row
    // 4, its birth time where the file system keeps one. Round 16 changes this expectation: round 15's copies, folders and
    // manifest (for the steps by hand, which round 16 removed) are gone; staging's copy of the steps holds what --adopt needs
    const st = statSync(userStateDir(f.env), { bigint: true });
    expect(JSON.parse(read(backupPath(plan.digest, '.izzy-ds/owner.json'))!)).toEqual({
      version: 1,
      id: plan.digest,
      uid: me,
      stateDir: stateOf(f.env),
      stateId: st.birthtimeNs > 0n ? `${st.dev}:${st.ino}:${st.birthtimeNs}` : `${st.dev}:${st.ino}`,
      user: userInfo().username,
      gid: process.getgid!(),
    });
  });
});

describe.skipIf(!posix)("row 1(b): another run finds the transaction: refused before it writes, with the way out to its record", () => {
  it('the way out sets XDG_CONFIG_HOME to the folder above the recorded one; followed as printed, the rollback finishes', async () => {
    const plan = await stoppedTwoSteps();
    const before = await readTree(f.root);
    const dir = stateOf(f.env);
    const refusal = notYours(inJournal, plan.digest, dir, wayOut(dir));
    for (const attempt of everyRun(otherEnv())) expect(message(await outcome(attempt()))).toBe(refusal);
    expect(await readTree(f.root)).toEqual(before); // nothing changed
    expect(existsSync(path.join(f.home, 'other'))).toBe(false); // nothing written, not even its own per-user folder
    expect(sorted(await rollbackPending(f.root, { XDG_CONFIG_HOME: path.dirname(dir) }))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md'), await pending()]).toEqual(['x\n', null, null]);
  });

  it('a recorded folder that is missing (the transaction began elsewhere): "finish it there", or --adopt; finishing there works', async () => {
    const plan = await stoppedTwoSteps();
    const dir = stateOf(f.env);
    const away = path.join(f.home, 'the-container');
    renameSync(path.dirname(dir), away); // the per-user folder of the machine (or container) that began it
    const refusal = notYours(inJournal, plan.digest, dir, null);
    for (const attempt of everyRun(otherEnv())) expect(message(await outcome(attempt()))).toBe(refusal);
    expect(read('docs/x.md')).toBe('x2\n');
    renameSync(away, path.dirname(dir)); // there
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect(read('docs/x.md')).toBe('x\n');
  });

  it('a recorded folder at a path with a space and a quote: the way out quotes it', async () => {
    const env = { XDG_CONFIG_HOME: path.join(f.home, "my config's") };
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(as(env), draft('init', [editX]));
    await stoppedAfter(plan, 1, env);
    const dir = stateOf(env);
    const way = `run env XDG_CONFIG_HOME='${path.dirname(dir).replace(/'/g, `'\\''`)}' ${cliAt(f.root)} apply --rollback`;
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toBe(notYours(inJournal, plan.digest, dir, way));
    expect(await rollbackPending(f.root, { XDG_CONFIG_HOME: path.dirname(dir) })).toEqual(['docs/x.md']);
  });

  // PR #21 fix round 2d (Printed commands): with izzy-ds installed in the repo at this version, the way out names that
  // install, as an absolute path, so it runs under sudo and from a folder below the root too
  it('a repo with izzy-ds installed at this version: the way out names the install by its absolute path', async () => {
    installKit(f.root, kitVersion()); // test input
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1, f.env);
    const dir = stateOf(f.env);
    const local = path.join(realpathSync.native(f.root), 'node_modules', '.bin', 'izzy-ds'); // printedCli's absolute form: the real root
    const way = `run env XDG_CONFIG_HOME=${path.dirname(dir)} ${local} apply --rollback`;
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toBe(notYours(inJournal, plan.digest, dir, way));
  });
});

describe.skipIf(!posix)('row 2: a staging folder another run began is left alone, and names its way out', () => {
  it("M-1's shape: its journal `pending` lost, another run is refused from owner.json, the copy stays; followed, the rollback finishes", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(at(JOURNAL_PATH)); // git clean: the apply created journal.json
    const dir = stateOf(f.env);
    const refusal = notYours(inStaging(plan.digest), plan.digest, dir, wayOut(dir));
    for (const attempt of everyRun(otherEnv())) expect(message(await outcome(attempt()))).toBe(refusal);
    expect(read(backupPath(plan.digest, 'docs/x.md'))).toBe('x\n'); // never swept
    expect(sorted(await rollbackPending(f.root, { XDG_CONFIG_HOME: path.dirname(dir) }))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', null]);
    expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
  });

  it("another run's staging folder, left after its apply was recorded, stays with its temp file when this run applies", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const first = await planned(f, draft('init', [editX]));
    expect(await applyPlan(f.root, applyOpts(f, first))).toMatchObject({ status: 'applied' });
    // what a run killed between its clean-up's record drop and its sweep leaves: the staging folder, owner.json in it, and a
    // temp file of the journal, all the first run's
    const owner = { version: 1, id: first.digest, uid: me, stateDir: stateOf(f.env) };
    await writeRepoFile(f.root, backupPath(first.digest, '.izzy-ds/owner.json'), `${JSON.stringify(owner)}\n`);
    await writeRepoFile(f.root, backupPath(first.digest, 'docs/x.md'), 'x\n');
    const temp = `.izzy-ds/${tempNameFor(first.digest, 'file', JOURNAL_PATH)}`;
    await writeRepoFile(f.root, temp, 'a temp file\n');
    // the other run made the same plan too (its digest is among the plans it sweeps temp files for), then applies another
    const other = as(otherEnv());
    await recordPlan(f.root, first, other.env);
    const second = await planned(other, draft('init', [editY], { phase: 'second' }));
    expect(await applyPlan(f.root, applyOpts(other, second))).toMatchObject({ status: 'applied' });
    expect([read(backupPath(first.digest, 'docs/x.md')), read(temp)]).toEqual(['x\n', 'a temp file\n']);
  });
});

describe.skipIf(!posix)("row 2: a staging folder another run's rollback kept holds nothing pending", () => {
  it('no refusal for it: the other run plans and applies, and its sweep leaves the kept folder', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1);
    writeFileSync(at('docs/x.md'), 'x2\nthe team adds a line\n');
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toMatch(/^the rollback finished, but izzy-ds kept files that changed since the apply stopped: /);
    expect(read(backupPath(plan.digest, '.izzy-ds/kept.txt'))).not.toBeNull();
    const other = as(otherEnv());
    const second = await planned(other, draft('init', [editY], { phase: 'second' }));
    expect(await applyPlan(f.root, applyOpts(other, second))).toMatchObject({ status: 'applied' });
    expect(read(backupPath(plan.digest, 'docs/x.md'))).toBe('x\n');
  });
});

describe.skipIf(process.platform === 'win32')('row 3: a per-user record alone holds a pending transaction: apply and planning name only --rollback', () => {
  it('LR1: stopped after two steps, journal.json removed: no stale refusal; followed, --rollback restores both files', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(at(JOURNAL_PATH));
    const before = await readTree(f.root);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(stoppedApply(plan));
    expect(message(await outcome(planned(f, draft('init', [editY], { phase: 'again' }))))).toBe(stoppedApply(plan));
    expect(await readTree(f.root)).toEqual(before); // nothing written, the copies included
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md'), existsSync(at('.izzy-ds/staging'))]).toEqual(['x\n', null, false]);
    expect((await planned(f, draft('init', [editX], { phase: 'again' }))).digest).toMatch(/^sha256:/); // planning works again
  });

  it('its rollback stopped after marking the record: planning names the unfinished rollback', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(at(JOURNAL_PATH));
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), recordSaved)).stopped).toBe(true);
    expect(message(await outcome(planned(f, draft('init', [editY], { phase: 'again' }))))).toBe(unfinished(plan));
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  it("the journal's `pending`: planning names only --rollback", async () => {
    const plan = await stoppedTwoSteps();
    expect(message(await outcome(planned(f, draft('init', [editY], { phase: 'again' }))))).toBe(
      `an interrupted apply (${plan.digest}) is pending; run ${cliAt(f.root)} apply --rollback`,
    );
  });

  it('a begin stopped between its record and its journal save: apply names only --rollback; followed, applying again applies', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, createA]));
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), recordSaved)).stopped).toBe(true);
    expect(await pending()).toBeNull();
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(stoppedApply(plan));
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied', applied: 2 });
  });

  it('a run killed in its clean-up, before its record is dropped: the record is of an applied plan, so nothing is pending', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    const recordDropped = (op: string, a: readonly string[]) => ['unlink', 'rm'].includes(op) && (a[0] ?? '').endsWith(`${path.sep}izzy-ds${path.sep}pending.json`);
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), recordDropped)).stopped).toBe(true);
    expect((await loadJournal(f.root)).entries.map((e) => e.id)).toEqual([plan.digest]);
    expect((await planned(f, draft('init', [editY], { phase: 'again' }))).digest).toMatch(/^sha256:/); // planning isn't refused
    await writeRepoFile(f.root, '.izzy-ds/plan.json', JSON.stringify(plan));
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'already-applied' });
  });

  it('a journal read through a link: planning still refuses over its `pending`, naming only --rollback', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const id = `sha256:${'e'.repeat(64)}`;
    mkdirSync(at('.izzy-ds'), { recursive: true });
    await saveJournal(f.root, { version: 1, entries: [], pending: { id, startedAt: '2026-11-03', done: [], backups: {} } });
    renameSync(at(JOURNAL_PATH), at('docs/journal.json'));
    symlinkSync('../docs/journal.json', at(JOURNAL_PATH));
    expect(message(await outcome(planned(f, draft('init', [editX]))))).toBe(`an interrupted apply is pending; run npx izzy-ds@${kitVersion()} apply --rollback`);
  });
});

describe.skipIf(!posix)('row 6 (N-2): the surviving mutants', () => {
  it.skipIf(me === 0)("MA9: a per-user folder whose parent exists but can't be written: the refusal names HOME and XDG_CONFIG_HOME", async () => {
    const locked = path.join(f.home, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o500); // test input: a folder this user owns but can't write in
    const env = { XDG_CONFIG_HOME: locked };
    try {
      // round 15, row 2: made on the path the check resolved (on macOS the temp folder is under /var, a link to /private/var)
      expect(message(await outcome(ensureUserStateDir(env)))).toBe(
        `izzy-ds can't create its per-user folder ${path.join(locked, 'izzy-ds')} (EACCES: permission denied, mkdir '${path.join(realpathSync.native(locked), 'izzy-ds')}'); ` +
          `set HOME or XDG_CONFIG_HOME to a folder uid ${me} can write`,
      );
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  // A rollback stopped right after it recorded its kept list (docs/x.md, with its copy), then the copy is replaced: a copy
  // is a regular file holding the bytes staged for that path, so anything else there is named as changed, never as the
  // version to find (MA10). The apply that finishes an interrupted rollback checks the list the same way (MA11).
  const keptThenStopped = async (): Promise<Plan> => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [editX, editY]));
    await stoppedAfter(plan, 2);
    writeFileSync(at('docs/x.md'), 'x2\nthe team adds a line\n');
    expect((await stopAt(scope(), { n: 2, after: true }, () => rollbackPending(f.root, f.env), recordSaved)).stopped).toBe(true); // its first write is the mark (issue #234)
    return plan;
  };
  const teamEdit = (note: string) => `docs/x.md: changed since the apply stopped; izzy-ds kept your version. ${note}`;
  for (const [what, replace] of [
    ['a folder', (copy: string) => (rmSync(copy), mkdirSync(copy))],
    ['a link to a file holding the staged bytes', (copy: string) => (renameSync(copy, `${copy}-aside`), symlinkSync(`${copy}-aside`, copy))],
    ['a file the team changed', (copy: string) => writeFileSync(copy, 'planted\n')],
  ] as const) {
    it(`MA10: the kept copy replaced by ${what}: --rollback names the copy as changed`, async () => {
      const plan = await keptThenStopped();
      replace(at(backupPath(plan.digest, 'docs/x.md')));
      expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
        `the rollback finished, but izzy-ds kept files that changed since the apply stopped: ${teamEdit('Its copy from before the apply changed')}.`,
      );
    });
  }

  it('MA11: the apply that finishes an interrupted rollback after its list was recorded, staging deleted: the copy is named as gone', async () => {
    const plan = await keptThenStopped();
    rmSync(at('.izzy-ds/staging'), { recursive: true });
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(
      'the last apply of this plan failed and its rollback was interrupted; izzy-ds finished the rollback (nothing needed restoring). Nothing was applied: ' +
        `fix what made it fail, then apply again. izzy-ds kept files that changed since the apply stopped: ${teamEdit('Its copy from before the apply is gone')}.`,
    );
  });

  for (const linked of ['.izzy-ds', JOURNAL_PATH]) {
    it(`MA13: ${linked} is a link to a journal whose \`pending\` names another uid: the link is named, never that uid's way out`, async () => {
      await writeRepoFile(f.root, 'docs/x.md', 'x\n');
      const plan = await planned(f, draft('init', [editX]));
      const elsewhere = path.join(f.root, 'docs', 'state');
      mkdirSync(elsewhere);
      const journal = { version: 1, entries: [], pending: { id: plan.digest, startedAt: '2026-11-03', done: [], backups: {}, uid: me + 1, stateDir: '/nowhere/izzy-ds' } };
      writeFileSync(path.join(elsewhere, 'journal.json'), `${JSON.stringify(journal)}\n`);
      if (linked === '.izzy-ds') {
        for (const name of ['plan.json', 'plan.diff']) renameSync(at(`.izzy-ds/${name}`), path.join(elsewhere, name));
        rmSync(at('.izzy-ds'), { recursive: true });
        symlinkSync('docs/state', at('.izzy-ds'));
      } else symlinkSync('../docs/state/journal.json', at(JOURNAL_PATH));
      const what = linked === '.izzy-ds' ? `.izzy-ds is a link to ${realpathSync.native(elsewhere)}; restore the folder` : `${JOURNAL_PATH} is a link to ${realpathSync.native(path.join(elsewhere, 'journal.json'))}; restore it`;
      for (const attempt of [() => applyPlan(f.root, applyOpts(f, plan)), () => rollbackPending(f.root, f.env)]) {
        expect(message(await outcome(attempt()))).toBe(`${what}, then run ${cliAt(f.root)} apply --rollback`);
      }
    });
  }
});

describe.skipIf(!posix)('row 1(c): no run writes a per-user folder inside a HOME another uid owns', () => {
  // The `uid` parameter stands in for another user; the HOME (or XDG_CONFIG_HOME) is this test's.
  it('a HOME another uid owns: refused before anything is made; one the run owns, or that it makes, is fine', async () => {
    const env = { HOME: f.home };
    // round 14, row 1: the folder named is the one that resolves
    expect(message(await outcome(ensureUserStateDir(env, process.platform, me + 1)))).toBe(
      `${realpathSync.native(f.home)} belongs to uid ${me}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me + 1} owns`,
    );
    expect(existsSync(path.join(f.home, '.config'))).toBe(false);
    const xdg = { XDG_CONFIG_HOME: path.join(f.home, 'config') };
    mkdirSync(xdg.XDG_CONFIG_HOME);
    expect(message(await outcome(ensureUserStateDir(xdg, process.platform, me + 1)))).toBe(
      `${realpathSync.native(f.home)}/config belongs to uid ${me}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me + 1} owns`,
    );
    // a per-user folder already there, owned by the HOME's owner, is no exception: only one the run itself owns is
    await ensureUserStateDir(xdg);
    expect(message(await outcome(ensureUserStateDir(xdg, process.platform, me + 1)))).toBe(
      `${realpathSync.native(f.home)}/config belongs to uid ${me}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me + 1} owns`,
    );
    expect(await ensureUserStateDir(env)).toBe(path.join(f.home, '.config', 'izzy-ds'));
    const made = { XDG_CONFIG_HOME: path.join(f.home, 'new', 'config') };
    expect(await ensureUserStateDir(made)).toBe(path.join(f.home, 'new', 'config', 'izzy-ds'));
  });
});
