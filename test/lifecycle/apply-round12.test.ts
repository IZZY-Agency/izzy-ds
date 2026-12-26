import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { checkUserStateFile, ensureUserStateDir, pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { toUndo } from './helpers/rollback-rule.js';
import { cliAt } from './helpers/printed.js';

// Task 3, round 12 (task-3-round12.md), the round-11 re-reviewer's findings (r11-review/findings.md in the ledger). Every
// repo, folder, plan, record and file below is a test input. Row 2: after a stop, --rollback never refuses over a copy; it
// decides from the file first. Row 3: a record-only rollback marks its record before it restores. Row 5: the in-process
// rollback's empty kept list is recorded. Row 8: a kept list names only copies that are there. Rows 4 and 7 have their
// message checks here; the ownership cases of rows 1, 4 and 7 run as real root in apply-sudo.test.ts.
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
const TEAM_EDIT = 'x\nTEAM EDIT\n';
const MANIFEST = { version: 1 as const, kit: '0.0.0', files: {}, blocks: {} };
const create = (p: string, c: string): ApplyStep => ({ kind: 'create', path: p, contents: c, owner: 'project' });
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const editY: ApplyStep = { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y2\n', description: 'edit' };
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => readFileSync(at(rel), 'utf8');
const outcome = <T>(p: Promise<T>) => p.then((r) => r, (e: Error) => e);
const message = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const pending = async () => (await loadJournal(f.root)).pending;
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
// the per-user record renamed into place (not the copy staged inside its lock folder)
const recordSaved = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith(`${path.sep}izzy-ds${path.sep}pending.json`);
const records = () => (existsSync(pendingRecordPath(f.env)) ? (JSON.parse(readFileSync(pendingRecordPath(f.env), 'utf8')) as { transactions: Record<string, unknown> }).transactions : {});

// The rollback's list (round 10): the header, then each entry.
const keptAll = (items: string[]) => `the rollback finished, but izzy-ds kept what it couldn't safely undo: ${items.join('. ')}.`;
const keptEdits = (items: string[]) => `the rollback finished, but izzy-ds kept files that changed since the apply stopped: ${items.join('. ')}.`;
const left = (p: string, why: string) => `${p}: ${why}; izzy-ds left it as it is`;
// Issue #224: docs/new/a.md with a link in place of the folder the apply made: not looked at, and kept.
const linked = () =>
  left('docs/new/a.md', `it now resolves to docs/new-real/a.md, not to the folder it was in when the apply began (through the symlink docs/new, which leads to ${realpathSync.native(at('docs/new-real'))})`) + toUndo('docs/new/a.md');
const GONE = 'its copy from before the apply is gone';
const CHANGED = 'its copy from before the apply changed';
const teamEdit = (p: string, note: string) => `${p}: changed since the apply stopped; izzy-ds kept your version. ${note[0]!.toUpperCase()}${note.slice(1)}`;
const unfinished = (plan: Plan) => `the rollback of the apply ${plan.digest} stopped before it finished; run ${cliAt(f.root)} apply --rollback`;

// A run stopped after its first `n` steps wrote, before the journal recorded them done.
async function stoppedAfter(plan: Plan, n: number): Promise<void> {
  await beginTransaction(f.root, plan, f.env);
  for (let i = 0; i < n; i++) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
}

describe.skipIf(process.platform === 'win32')('row 2: after a stop, --rollback never refuses over a copy; it decides from the file first', () => {
  it("F2: a team edit plus a deleted staging folder: the rollback finishes, the edit stays, docs/y.md is listed with its reason", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [editY, editX]));
    await stoppedAfter(plan, 1); // docs/y.md written; docs/x.md never touched by the apply
    writeFileSync(at('docs/x.md'), TEAM_EDIT);
    rmSync(at('.izzy-ds/staging'), { recursive: true }); // git clean -fdX
    // the resume still refuses (round 11, row 1), naming only --rollback
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toMatch(/so it changed nothing; run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback$/);
    const lines: Record<string, string> = { 'docs/y.md': left('docs/y.md', GONE), 'docs/x.md': teamEdit('docs/x.md', GONE) };
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptAll(Object.keys(plan.base).sort().map((p) => lines[p]!)));
    expect(read('docs/x.md')).toBe(TEAM_EDIT);
    expect(read('docs/y.md')).toBe('y2\n');
    expect(await pending()).toBeNull();
    expect(records()).toEqual({});
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
  });

  it('F2b: the team edits the file the apply changed, staging deleted: kept as the team left it, and the rollback finishes', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1);
    writeFileSync(at('docs/x.md'), 'x2\nTEAM EDIT\n');
    rmSync(at('.izzy-ds/staging'), { recursive: true });
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptEdits([teamEdit('docs/x.md', GONE)]));
    expect(read('docs/x.md')).toBe('x2\nTEAM EDIT\n');
    expect(await pending()).toBeNull();
  });

  for (const [what, fault, why] of [
    ['edited', (copy: string) => writeFileSync(copy, 'planted\n'), CHANGED],
    ['a link', (copy: string) => (rmSync(copy), symlinkSync(path.join(f.home, 'elsewhere'), copy)), CHANGED],
    ['gone', (copy: string) => rmSync(copy), GONE],
  ] as const) {
    it(`a file holding the apply's version, its copy ${what}: kept as it is with the reason, and the rollback finishes`, async () => {
      await writeRepoFile(f.root, 'docs/x.md', 'x\n');
      await writeRepoFile(f.root, 'docs/y.md', 'y\n');
      const plan = await planned(f, draft('init', [editX, editY]));
      await stoppedAfter(plan, 2);
      writeFileSync(path.join(f.home, 'elsewhere'), 'x\n'); // test input: a link's target, never read through
      fault(at(backupPath(plan.digest, 'docs/x.md')));
      expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptAll([left('docs/x.md', why)]));
      expect(read('docs/x.md')).toBe('x2\n'); // nothing to put back: it stays as the apply left it
      expect(read('docs/y.md')).toBe('y\n'); // the rest is rolled back
      expect(await pending()).toBeNull();
      expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
    });
  }

  it("the manifest's copy gone after the apply saved the manifest: the manifest is kept with the reason; the rest rolls back", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await saveManifest(f.root, MANIFEST);
    const plan = await planned(f, draft('init', [editX, { kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit' }]));
    const manifest = path.join(realpathSync.native(f.root), MANIFEST_PATH);
    const saved = (op: string, a: readonly string[]) => op === 'rename' && (a[1] === manifest || a[1] === at(MANIFEST_PATH));
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), saved)).stopped).toBe(true);
    const applied = read(MANIFEST_PATH);
    rmSync(at(backupPath(plan.digest, MANIFEST_PATH)));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptAll([left(MANIFEST_PATH, GONE)]));
    expect(read(MANIFEST_PATH)).toBe(applied);
    expect(read('docs/x.md')).toBe('x\n');
    expect(existsSync(at('.claude/skills/izzy-ds/SKILL.md'))).toBe(false);
    expect(await pending()).toBeNull();
  });

  it('a record with no copy of a file that existed (O5): never deleted; kept with the reason, and the rollback finishes', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await stoppedAfter(plan, 1);
    // test input: the record and the journal both say docs/x.md has no copy, while the record's base says it existed
    const file = pendingRecordPath(f.env);
    const rec = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { backups: Record<string, string | null> }> };
    for (const t of Object.values(rec.transactions)) t.backups['docs/x.md'] = null;
    writeFileSync(file, JSON.stringify(rec));
    const journal = JSON.parse(read(JOURNAL_PATH)) as { pending: { backups: Record<string, string | null> } };
    journal.pending.backups['docs/x.md'] = null;
    writeFileSync(at(JOURNAL_PATH), JSON.stringify(journal));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptAll([left('docs/x.md', 'izzy-ds made no copy of it before the apply')]));
    expect(read('docs/x.md')).toBe('x2\n');
    void plan;
  });

  it('in the process that applied, a copy a run step removed: the rollback lists it, and --rollback then keeps it and finishes', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install], { packageManager: 'npm' }));
    const copy = backupPath(plan.digest, 'docs/x.md');
    const runner = fakeRunner(() => {
      rmSync(at(copy)); // test input: the command removes the staged copy, then fails
      return 1;
    }).runner;
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan, { runner }))))).toBe(
      `step 2 failed: npm install exited with code 1; the rollback is not finished: it restored nothing but couldn't restore docs/x.md: ${GONE}; run ${cliAt(f.root)} apply --rollback`,
    );
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptAll([left('docs/x.md', GONE)]));
    expect(read('docs/x.md')).toBe('x2\n');
    expect(await pending()).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('row 3: a record-only rollback marks its record before it restores', () => {
  // P-r3b: a stop after two steps; the journal is lost; the team makes docs/new a link to its own docs/new-real
  async function pr3b(): Promise<Plan> {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), editX]));
    await stoppedAfter(plan, 2);
    rmSync(at(JOURNAL_PATH)); // the pending is lost; the per-user record has it
    rmSync(at('docs/new'), { recursive: true });
    mkdirSync(at('docs/new-real'));
    symlinkSync('new-real', at('docs/new'));
    return plan;
  }
  const recordLock = (op: string, a: readonly string[]) => op === 'mkdir' && (a[0] ?? '').includes(`${path.sep}pending.json.lock.tmp-`);
  const listed = (plan: Plan) => keptAll([linked(), left('docs/new', "it isn't the folder the apply created")]);

  // the record-only rollback's first and second record writes: before the first (b4ee9f6: after its restores; now before
  // anything), and before the second (now after its restores, the record marked rolling back). Each record write makes its
  // lock's temp folder, then writeFileSafe makes it again (mkdir -p) for the owner record: so the 1st and the 3rd mkdir.
  for (const [n, which] of [
    [1, 'first'],
    [3, 'second'],
  ] as const) {
    it(`P-r3b: stopped right before its ${which} record write; an apply writes nothing through the link, and --rollback finishes`, async () => {
      const plan = await pr3b();
      expect((await stopAt(scope(), { n, after: false }, () => rollbackPending(f.root, f.env), recordLock)).stopped).toBe(true);
      const r = await outcome(applyPlan(f.root, applyOpts(f, plan)));
      expect(r).toBeInstanceOf(Error);
      if (n === 3) expect(message(r)).toBe(unfinished(plan));
      expect(existsSync(at('docs/new-real/a.md'))).toBe(false);
      expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(listed(plan));
      expect(read('docs/x.md')).toBe('x\n');
      expect(existsSync(at('docs/new-real/a.md'))).toBe(false);
      expect(records()).toEqual({});
    });
  }

  it('the record-only rollback marks the record rolling back before it restores anything', async () => {
    const plan = await pr3b();
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), recordSaved)).stopped).toBe(true);
    expect(read('docs/x.md')).toBe('x2\n'); // nothing restored yet
    const rec = Object.values(records())[0] as { rollingBack?: boolean };
    expect(rec.rollingBack).toBe(true);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(unfinished(plan));
    expect(message(await outcome(beginTransaction(f.root, plan, f.env)))).toBe(unfinished(plan));
  });
});

describe.skipIf(process.platform === 'win32')('row 3: a record marked rolling back is rolled back from, even with its staging folder gone', () => {
  it('stopped right after the mark, then the team deletes staging: --rollback rolls back from the record and lists what it kept', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), editX]));
    await stoppedAfter(plan, 2);
    rmSync(at(JOURNAL_PATH));
    rmSync(at('docs/new'), { recursive: true });
    mkdirSync(at('docs/new-real'));
    symlinkSync('new-real', at('docs/new'));
    expect((await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), recordSaved)).stopped).toBe(true);
    rmSync(at('.izzy-ds/staging'), { recursive: true });
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptAll([linked(), left('docs/x.md', GONE), left('docs/new', "it isn't the folder the apply created")]));
    expect(read('docs/x.md')).toBe('x2\n');
    expect(records()).toEqual({});
  });
});

describe.skipIf(process.platform === 'win32')('row 5 (Mj): the in-process rollback records its empty kept list', () => {
  it("a failing apply's rollback stopped right after it clears the journal: an apply refuses until --rollback finishes", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install], { packageManager: 'npm' }));
    // the journal saves of a failing apply: begin, rolling back, cleared (removed: the apply made it). The step's
    // checkpoint is staging's progress file (A2-14), not a journal save, so the stop is picked by what it is: the
    // journal's one removal, which is the clear.
    const journalCleared = (op: string, a: readonly string[]) => op === 'unlink' && (a[0] ?? '').endsWith(path.join('.izzy-ds', 'journal.json'));
    const r = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })), journalCleared);
    expect(r.stopped).toBe(true);
    expect(await pending()).toBeNull();
    expect(read('docs/x.md')).toBe('x\n');
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(unfinished(plan));
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(records()).toEqual({});
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
  });
});

describe.skipIf(process.platform === 'win32')('row 8 (N-3): a kept list names only copies that are there', () => {
  it('stopped in the clean-up, then the team deletes staging: the list says the copy is gone, and names no folder to delete', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [editX, editY]));
    await stoppedAfter(plan, 2);
    writeFileSync(at('docs/x.md'), 'x2\nthe team adds a line\n');
    // stopped right after it recorded the kept list (the record's second write: the mark is its first, issue #234), before kept.txt
    expect((await stopAt(scope(), { n: 2, after: true }, () => rollbackPending(f.root, f.env), recordSaved)).stopped).toBe(true);
    rmSync(at('.izzy-ds/staging'), { recursive: true });
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(keptEdits([teamEdit('docs/x.md', GONE)]));
    expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
    void stagingDir;
  });
});

describe.skipIf(process.platform === 'win32')('rows 1(b), 4 and 7: what a transaction records, and the messages a normal user gets', () => {
  // round 13, row 1(a): with the per-user folder holding its record (apply-round13.test.ts), no longer root's SUDO_UID
  it('row 1(b): begin records the uid that began the transaction', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await beginTransaction(f.root, plan, f.env);
    const p = (await pending()) as { uid?: number; sudoUid?: number } | null;
    expect(p?.uid).toBe(process.getuid!());
    expect(p?.sudoUid).toBeUndefined();
  });

  // round 13, row 1(c): through the record's own check (the folder's would name its XDG_CONFIG_HOME first, row 1(c), since
  // the `uid` parameter stands in for another user and no test here can chown)
  it.skipIf(process.getuid === undefined)('row 4 (M-2): SUDO_UID on a process that is not root changes nothing: the chown message', async () => {
    const dir = await ensureUserStateDir(f.env);
    const file = path.join(dir, 'pending.json');
    writeFileSync(file, '{}\n', { mode: 0o600 });
    const owner = lstatSync(file).uid;
    const me = owner + 1; // test input: the user running izzy-ds, who isn't the record's owner (not root either)
    expect(message(await outcome(checkUserStateFile(file, process.platform, me, { ...f.env, SUDO_UID: '0' })))).toBe(
      `${file} is owned by another user (uid ${owner}), as a run under sudo leaves it; make it yours (sudo chown ${me} ${file}), then run the command again`,
    );
  });

  it.skipIf(process.getuid === undefined || process.getuid() === 0)("row 7 (N-2): a per-user folder izzy-ds can't create: the refusal names HOME and XDG_CONFIG_HOME", async () => {
    const locked = path.join(f.home, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o500); // test input: a folder this user can't write in
    const env = { XDG_CONFIG_HOME: path.join(locked, 'config') };
    try {
      const r = message(await outcome(applyPlan(f.root, { confirmedDigest: '', consented: false, env })));
      // round 15, row 2: each folder is made on the path the check resolved (on macOS the temp folder is under /var, a link)
      expect(r).toBe(
        `izzy-ds can't create its per-user folder ${userStateDir(env)} (EACCES: permission denied, mkdir '${path.join(realpathSync.native(locked), 'config')}'); ` +
          `set HOME or XDG_CONFIG_HOME to a folder uid ${process.getuid!()} can write`,
      );
    } finally {
      chmodSync(locked, 0o700);
    }
    // its way out: XDG_CONFIG_HOME set to a folder this user can write
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
  });
});
