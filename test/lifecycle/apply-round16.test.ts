import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { adoptPending, applyPlan, applyStepAt, assertMayPlan, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { plansMadeHere } from '../../src/lifecycle/plan/consent.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import * as userDir from '../../src/lifecycle/user-dir.js';
import { applyLockPath, ensureUserStateDir, pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';
import { saveJournal } from './helpers/journal.js';

// Task 3, round 16 (task-3-round16.md), the round-15 re-reviewer's findings (r15-review/findings.md in the ledger). Every
// repo, folder, plan, record and file below is a test input. "Another run" is the same uid with another per-user folder
// (XDG_CONFIG_HOME); other uids, root, sudo, chowns and ext4 inode reuse are in apply-sudo.test.ts, as real root.
let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
});
afterEach(async () => {
  undo();
  // a test that locks a folder unlocks it, but a failing one may not: make the fixture removable either way
  for (const p of [f.home, path.join(f.home, 'config')]) if (existsSync(p)) chmodSync(p, 0o755);
  await dropFixture(f);
});
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const outcome = (p: Promise<unknown>) => p.then((r) => r, (e: Error) => e);
const message = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const sorted = (r: unknown) => [...(r as string[])].sort();
const me = process.getuid?.() ?? -1;
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const as = (env: NodeJS.ProcessEnv): Fixture => ({ ...f, env });
const otherEnv = () => ({ XDG_CONFIG_HOME: path.join(f.home, 'other') });
const stateOf = (env: NodeJS.ProcessEnv) => path.join(realpathSync.native(path.dirname(userStateDir(env))), 'izzy-ds');
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
const ADOPT = () => `if that run, container or machine is gone for good, run ${cliAt(f.root)} apply --rollback --adopt`;
const head = (subject: string, id: string, owner: number, dir: string, why: string) =>
  `${subject} an apply in progress (${id}) that uid ${owner} began, with its record in ${dir}${why}; izzy-ds finishes a transaction only as the uid that began ` +
  'it, from that record, so nothing was changed: ';
const IN_JOURNAL = `${JOURNAL_PATH} records`;
const inStaging = (id: string) => `${stagingDir(id)} holds`;
const MISSING = ", which isn't here";
const NO_LONGER = ', which no longer holds it';
// --adopt: round 16's one way out where round 15 printed steps by hand (the module's export, or undefined before it)
// what a note must never do: invite deleting a staging folder that holds copies
const invitesDeleting = (notes: readonly string[]) => notes.some((n) => /delete (it|\.izzy-ds\/staging)/.test(n));

// docs/x.md edited and docs/new/a.md made by a run (with `env`'s per-user folder) stopped after both steps
async function stoppedTwoSteps(env: NodeJS.ProcessEnv = f.env): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned(as(env), draft('init', [editX, createA]));
  await beginTransaction(f.root, plan, env);
  for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(as(env), plan));
  return plan;
}
async function undone(): Promise<void> {
  expect([read('docs/x.md'), read('docs/new/a.md'), existsSync(at('docs/new')), existsSync(at('.izzy-ds/staging'))]).toEqual(['x\n', null, false, false]);
  expect((await loadJournal(f.root)).pending).toBeNull();
  expect(await rollbackPending(f.root, f.env)).toEqual([]);
}

// Round 17, row 5 changes Q1, Q1b and Q1c: with no journal `pending`, nothing ties staging's copy of the steps to a run, so
// --adopt never takes it over. It lists each copy with its path, marks the folder kept (never swept, no longer pending) and
// restores nothing; the copies stay, no note invites deleting them, and nothing is pending after it (listedAndKept).
async function listedAndKept(plan: Plan, said: string): Promise<void> {
  expect(said).toBe(
    `${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) that the journal doesn't record as pending, so izzy-ds can't tie them to the run ` +
      `that made them, and restored nothing: ${backupPath(plan.digest, 'docs/x.md')} is docs/x.md's version from before the apply; izzy-ds keeps this folder, never ` +
      'deletes it, and no longer counts it as pending',
  );
  expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
  expect(read(backupPath(plan.digest, '.izzy-ds/kept.txt'))).toBe(`${said}\n`);
  expect(await rollbackPending(f.root, f.env)).toEqual([]);
  await assertMayPlan(f.root, f.env);
}

describe.skipIf(!posix)("row 1 (M-1): a staging folder is this run's only when its record holds the digest", () => {
  it('Q1: the record gone and the journal lost: lost, with --adopt; --adopt lists the copies and keeps them; no note invites deleting them', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    const notes: string[] = [];
    const said = message(await outcome(rollbackPending(f.root, f.env, { note: (s) => notes.push(s) })));
    expect(said).toBe(`${head(inStaging(plan.digest), plan.digest, me, stateOf(f.env), NO_LONGER)}${ELSEWHERE}; ${ADOPT()}`);
    expect(read(backupPath(plan.digest, 'docs/x.md'))).toBe('x\n');
    await listedAndKept(plan, message(await outcome(adoptPending(f.root, f.env, { note: (s) => notes.push(s) }))));
    expect(invitesDeleting(notes)).toBe(false);
  });

  it("Q1b: the record gone, the journal's pending set to null: the same", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const j = JSON.parse(read(JOURNAL_PATH)!) as Record<string, unknown>;
    writeFileSync(at(JOURNAL_PATH), `${JSON.stringify({ ...j, pending: null }, null, 2)}\n`);
    const notes: string[] = [];
    expect(message(await outcome(rollbackPending(f.root, f.env, { note: (s) => notes.push(s) })))).toBe(
      `${head(inStaging(plan.digest), plan.digest, me, stateOf(f.env), NO_LONGER)}${ELSEWHERE}; ${ADOPT()}`,
    );
    await listedAndKept(plan, message(await outcome(adoptPending(f.root, f.env))));
    expect(invitesDeleting(notes)).toBe(false);
  });

  it('Q1c: the record "not a record izzy-ds wrote", deleted as told, then the journal lost: lost, and --adopt lists and keeps the copies', async () => {
    const plan = await stoppedTwoSteps();
    writeFileSync(pendingRecordPath(f.env), 'garbage\n', { mode: 0o600 });
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(`${pendingRecordPath(f.env)} is not a record izzy-ds wrote; delete it and re-run`);
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    const notes: string[] = [];
    expect(message(await outcome(rollbackPending(f.root, f.env, { note: (s) => notes.push(s) })))).toContain(`; ${ADOPT()}`);
    await listedAndKept(plan, message(await outcome(adoptPending(f.root, f.env, { note: (s) => notes.push(s) }))));
    expect(invitesDeleting(notes)).toBe(false);
  });

  it('Q7: planning, and a fresh apply, are refused by the pending check before the adopt, and nothing is swept', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    expect(message(await outcome(assertMayPlan(f.root, f.env)))).toContain(ADOPT());
    expect(existsSync(at(stagingDir(plan.digest)))).toBe(true);
  });

  it('the journal and the staging copy of the steps both lost: --adopt restores nothing, lists each copy, and the folder is never swept', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    rmSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')));
    const said = message(await outcome(adoptPending(f.root, f.env)));
    // round 17, row 5: with the journal lost, no `pending` ties the folder to a run, whatever its copy of the steps
    expect(said).toBe(
      `${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) that the journal doesn't record as pending, so izzy-ds can't tie them to the run that ` +
        `made them, and restored nothing: ${backupPath(plan.digest, 'docs/x.md')} is docs/x.md's version from before the apply; izzy-ds keeps this folder, never ` +
        'deletes it, and no longer counts it as pending',
    );
    expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
    // kept, with the same list and no invitation to delete it, so no run is stranded behind it
    expect(read(backupPath(plan.digest, '.izzy-ds/kept.txt'))).toBe(`${said}\n`);
    expect(invitesDeleting([said])).toBe(false);
    // a later apply, and its sweep, leave it
    const later = await planned(f, draft('init', [{ kind: 'create', path: 'docs/z.md', contents: 'z\n', owner: 'project' }], { phase: 'z' }));
    expect(await applyPlan(f.root, applyOpts(f, later))).toMatchObject({ status: 'applied' });
    expect(existsSync(at(backupPath(plan.digest, 'docs/x.md')))).toBe(true);
  });

  it('the staging copy of the steps is written at begin, 0644 before its rename, beside owner.json', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    const was = process.umask(0o077);
    try {
      await beginTransaction(f.root, plan, f.env);
    } finally {
      process.umask(was);
    }
    const file = at(backupPath(plan.digest, '.izzy-ds/transaction.json'));
    expect((lstatSync(file).mode & 0o777).toString(8)).toBe('644');
    const t = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect([t.id, t.backups]).toEqual([plan.digest, { 'docs/x.md': backupPath(plan.digest, 'docs/x.md') }]);
  });
});

describe.skipIf(!posix)('row 2 (M-3): --adopt keeps team edits and never follows a link', () => {
  it('Q2: team edits made after the stop, the per-user folder lost: --adopt keeps both, lists them, and loses nothing', async () => {
    const plan = await stoppedTwoSteps();
    writeFileSync(at('docs/x.md'), 'x2\nTEAM EDIT\n');
    writeFileSync(at('docs/new/a.md'), 'a\nTEAM LINE\n');
    const dir = stateOf(f.env);
    rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
    const said = message(await outcome(rollbackPending(f.root, f.env)));
    expect(said).toBe(`${head(IN_JOURNAL, plan.digest, me, dir, MISSING)}${ELSEWHERE}; ${ADOPT()}`);
    expect(said).not.toContain('by hand');
    const kept = message(await outcome(adoptPending(f.root, f.env)));
    expect(kept).toContain('docs/x.md: changed since the apply stopped; izzy-ds kept your version');
    expect(kept).toContain('docs/new/a.md: changed since the apply stopped; izzy-ds kept your version (the apply had created it)');
    expect([read('docs/x.md'), read('docs/new/a.md'), (await loadJournal(f.root)).pending]).toEqual(['x2\nTEAM EDIT\n', 'a\nTEAM LINE\n', null]);
  });

  it("Q9: the team's link where the apply made docs/new: --adopt never follows it, and docs/new-real/a.md stays", async () => {
    await stoppedTwoSteps();
    renameSync(at('docs/new'), at('docs/new-real'));
    symlinkSync('new-real', at('docs/new'));
    rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
    const kept = message(await outcome(adoptPending(f.root, f.env)));
    expect(kept).toMatch(/^the rollback finished, but izzy-ds kept what it couldn't safely undo: /);
    expect(kept).toContain('docs/new/a.md: ');
    expect(kept).toContain('(through the symlink docs/new');
    expect([read('docs/new-real/a.md'), lstatSync(at('docs/new')).isSymbolicLink(), read('docs/x.md')]).toEqual(['a\n', true, 'x\n']);
  });
});

describe.skipIf(!posix)("row 3 (M-2, N3): this run's own record first, and a way out never names a folder mayUse refuses", () => {
  it("N3: the journal's uid edited to another real user: the owner's own record holds it, so the owner finishes", async () => {
    await stoppedTwoSteps();
    const j = JSON.parse(read(JOURNAL_PATH)!) as { pending: Record<string, unknown> };
    writeFileSync(at(JOURNAL_PATH), JSON.stringify({ ...j, pending: { ...j.pending, uid: 1 } }, null, 2)); // uid 1: daemon on macOS and Linux
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', null]);
  });

  it("the recorded folder's parent now world-writable and not sticky (mayUse refuses it): lost with --adopt, never its own folder again", async () => {
    const plan = await stoppedTwoSteps();
    const P = f.env.XDG_CONFIG_HOME!;
    chmodSync(P, 0o777);
    const said = message(await outcome(rollbackPending(f.root, f.env)));
    expect(said.startsWith(head(IN_JOURNAL, plan.digest, me, stateOf(f.env), `, which uid ${me} may not use (${realpathSync.native(P)} can be written by any uid and isn't sticky, so another uid could swap what it holds)`))).toBe(true);
    expect(said).toContain(ADOPT());
    expect(said).not.toContain(`run env XDG_CONFIG_HOME=${path.dirname(stateOf(f.env))}`);
    // its own folder is that one: --adopt names what to set, then from a folder of its own it finishes
    expect(message(await outcome(adoptPending(f.root, f.env)))).toContain("can be written by any uid and isn't sticky");
    expect(sorted(await adoptPending(f.root, otherEnv()))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', null]);
    chmodSync(P, 0o755);
  });
});

describe.skipIf(!posix)("row 4 (N-1): the recorded folder's identity is its dev/ino, birth time where there is one, and it must be a folder", () => {
  // Linux hands a freed inode out again (ext4, the lowest free one first; in the container the first or second entry made
  // takes it): what is at `p` removed, then entries made beside it (`make`, at most 32) until one takes inode `ino`, which is
  // moved to `p` (a rename keeps the inode); the others are removed. False on a file system that never hands it out again
  // (APFS, tmpfs), or when none took it.
  const remake = (p: string, ino: bigint, make: (q: string) => void): boolean => {
    rmSync(p, { recursive: true, force: true });
    const made: string[] = [];
    try {
      for (let i = 0; i < 32; i++) {
        const q = `${p}.fill-${i}`;
        make(q);
        if (statSync(q, { bigint: true }).ino === ino) {
          renameSync(q, p);
          return true;
        }
        made.push(q);
      }
      return false;
    } finally {
      for (const q of made) rmSync(q, { recursive: true, force: true });
    }
  };

  // the nb flake (round 15's apply-round10 "the per-user folder is a file", once in a full nb run): a file written where the
  // recorded folder was can take its inode on ext4 without birth times, and round 15 took it for the recorded folder
  it('a file where the recorded folder was is never the recorded folder, whatever inode it took: lost', async () => {
    const plan = await stoppedTwoSteps();
    const dir = userStateDir(f.env);
    const ino = statSync(dir, { bigint: true }).ino;
    rmSync(dir, { recursive: true });
    if (!remake(dir, ino, (q) => writeFileSync(q, 'a file\n'))) writeFileSync(dir, 'a file\n'); // its inode where the file system gives it
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      `${head(IN_JOURNAL, plan.digest, me, stateOf(f.env), ", which isn't the folder that held it when the apply began")}${ELSEWHERE}; ${ADOPT()}`,
    );
  });

  it('the per-user folder deleted and made again with its inode (ext4), the journal lost: lost (eb: by its birth time; nb, limit 5: its record), and --adopt lists the copies and keeps the folder (no journal ties them to a run)', async (ctx) => {
    const plan = await stoppedTwoSteps();
    const dir = userStateDir(f.env);
    const was = statSync(dir, { bigint: true });
    // the folder first: a file freed before it (the journal) would be the lowest free inode, which ext4 hands out next
    if (!remake(dir, was.ino, (q) => mkdirSync(q, { mode: 0o700 }))) ctx.skip(); // no inode reuse here: nothing to pin
    rmSync(at(JOURNAL_PATH));
    const now = statSync(dir, { bigint: true });
    // with a birth time the re-made folder is another one; without (limit 5) it counts as the recorded one, and its record
    // doesn't hold the transaction (row 1): lost either way, so no copy is ever swept or offered for deletion
    const why = now.birthtimeNs > 0n && now.birthtimeNs !== was.birthtimeNs ? ", which isn't the folder that held it when the apply began" : NO_LONGER;
    const notes: string[] = [];
    expect(message(await outcome(rollbackPending(f.root, f.env, { note: (n) => notes.push(n) })))).toBe(
      `${head(inStaging(plan.digest), plan.digest, me, stateOf(f.env), why)}${ELSEWHERE}; ${ADOPT()}`,
    );
    expect([invitesDeleting(notes), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual([false, 'x\n']);
    // round 17, row 5: the journal is lost, so no pending ties staging's copy of the steps to a run: --adopt lists the copies,
    // keeps the folder and touches nothing of the repo's (the folder is not deleted, and no way out offers to)
    expect(message(await outcome(adoptPending(f.root, f.env)))).toContain("that the journal doesn't record as pending");
    expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
  });

  it('begin records the birth time where the file system keeps one', async () => {
    await stoppedTwoSteps();
    const st = statSync(userStateDir(f.env), { bigint: true });
    const id = (await loadJournal(f.root)).pending!.stateId!;
    expect(id).toBe(st.birthtimeNs > 0n ? `${st.dev}:${st.ino}:${st.birthtimeNs}` : `${st.dev}:${st.ino}`);
  });
});

describe.skipIf(!posix)('row 5 (N-2): the readers that vouch for a record ask mayUse', () => {
  it("plansMadeHere: a per-user folder mayUse refuses vouches for no plan", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    expect(await plansMadeHere(f.root, f.env)).toEqual([plan.digest]);
    chmodSync(f.env.XDG_CONFIG_HOME!, 0o777);
    try {
      expect(await plansMadeHere(f.root, f.env)).toEqual([]);
    } finally {
      chmodSync(f.env.XDG_CONFIG_HOME!, 0o755);
    }
  });
});

describe.skipIf(!posix || me === 0)('row 6 (N-3): a recorded folder this uid can no longer read', () => {
  // round 18 (finding 4): the refusal no longer offers --adopt (row 9's --adopt refuses with the same chmod); typed by hand,
  // it names the chmod, and that finishes
  for (const way of ['the chmod, then --rollback', '--adopt, typed by hand'] as const) {
    it(`~/.config at mode 000: named, with the chmod; following ${way} as printed, it finishes`, async () => {
      const plan = await stoppedTwoSteps();
      const P = f.env.XDG_CONFIG_HOME!;
      const realP = realpathSync.native(P);
      chmodSync(P, 0o000);
      try {
        const said = message(await outcome(rollbackPending(f.root, f.env)));
        expect(said).toBe(
          `${head(IN_JOURNAL, plan.digest, me, stateOf(f.env), `, which uid ${me} can't read (${realP} can't be entered)`)}make it readable again (chmod u+rwx ${realP}), ` +
            `then run ${cliAt(f.root)} apply --rollback`,
        );
        if (way !== 'the chmod, then --rollback') {
          // round 17, row 9 changes this: --adopt can't check the recorded folder's lock, so it refuses, from any folder,
          // naming the folder and the chmod; followed as printed, the chmod and --rollback finish it
          const refused = message(await outcome(adoptPending(f.root, otherEnv())));
          expect(refused).toBe(
            `izzy-ds can't tell whether a run of uid ${me} holds this repo's apply lock in ${stateOf(f.env)}, which uid ${me} can't read, so it took nothing over ` +
              `and nothing was changed: make it readable again (chmod u+rwx ${realP}), then run ${cliAt(f.root)} apply --rollback`,
          );
          expect(message(await outcome(adoptPending(f.root, f.env)))).toBe(refused);
          execFileSync('sh', ['-c', /\((chmod u\+rwx \S+)\)/.exec(refused)![1]!]);
          expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
        } else {
          execFileSync('sh', ['-c', /\((chmod u\+rwx \S+)\)/.exec(said)![1]!]);
          expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
        }
        expect([read('docs/x.md'), read('docs/new/a.md'), (await loadJournal(f.root)).pending]).toEqual(['x\n', null, null]);
      } finally {
        chmodSync(P, 0o755);
      }
    });
  }

  // round 17, row 9 changes the --adopt part: it can't check the lock in a folder it can't enter, so it refuses with the chmod
  it('the per-user folder itself at mode 000: the same; --adopt from another folder names the chmod too, and following it finishes', async () => {
    const plan = await stoppedTwoSteps();
    const dir = userStateDir(f.env);
    chmodSync(dir, 0o000);
    try {
      const said = message(await outcome(rollbackPending(f.root, otherEnv())));
      expect(said).toContain(`, which uid ${me} can't read (${stateOf(f.env)} can't be entered)`);
      expect(said).toContain(`make it readable again (chmod u+rwx ${stateOf(f.env)}), then run ${cliAt(f.root)} apply --rollback`);
      const refused = message(await outcome(adoptPending(f.root, otherEnv())));
      expect(refused).toContain(`make it readable again (chmod u+rwx ${stateOf(f.env)}), then run ${cliAt(f.root)} apply --rollback`);
      execFileSync('sh', ['-c', /\((chmod u\+rwx \S+)\)/.exec(refused)![1]!]);
      expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    } finally {
      chmodSync(dir, 0o700);
    }
    void plan;
  });
});

describe.skipIf(!posix)('row 7 (N-4): a folder any uid can write, and not sticky, is refused anywhere on the path', () => {
  it('above P, and as P, for the run itself', async () => {
    const pub = path.join(f.home, 'pub');
    mkdirSync(path.join(pub, 'cfg'), { recursive: true });
    chmodSync(pub, 0o777);
    const refusal = (p: string) => `${realpathSync.native(p)} can be written by any uid and isn't sticky, so another uid could swap what it holds; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me} owns`;
    expect(message(await outcome(ensureUserStateDir({ XDG_CONFIG_HOME: path.join(pub, 'cfg') })))).toBe(refusal(pub));
    expect(message(await outcome(ensureUserStateDir({ XDG_CONFIG_HOME: pub })))).toBe(refusal(pub));
    expect(existsSync(path.join(pub, 'cfg', 'izzy-ds'))).toBe(false);
    chmodSync(pub, 0o755);
  });

  it('as written only (a link below it leads elsewhere), and as resolved only (a link on the way leads into it)', async () => {
    const refusal = (p: string) => `${p} can be written by any uid and isn't sticky, so another uid could swap what it holds; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me} owns`;
    const home = realpathSync.native(f.home);
    // written: home/pub (0777) / l -> home/safe; P = home/pub/l/cfg resolves to home/safe/cfg, with no open folder on it
    mkdirSync(path.join(home, 'pub'));
    mkdirSync(path.join(home, 'safe', 'cfg'), { recursive: true });
    symlinkSync(path.join(home, 'safe'), path.join(home, 'pub', 'l'));
    chmodSync(path.join(home, 'pub'), 0o777);
    // resolved: home/l2 -> home/pub2 (0777); P = home/l2/cfg resolves to home/pub2/cfg, and as written passes no open folder
    mkdirSync(path.join(home, 'pub2', 'cfg'), { recursive: true });
    symlinkSync(path.join(home, 'pub2'), path.join(home, 'l2'));
    chmodSync(path.join(home, 'pub2'), 0o777);
    try {
      expect(message(await outcome(ensureUserStateDir({ XDG_CONFIG_HOME: path.join(home, 'pub', 'l', 'cfg') })))).toBe(refusal(path.join(home, 'pub')));
      expect(message(await outcome(ensureUserStateDir({ XDG_CONFIG_HOME: path.join(home, 'l2', 'cfg') })))).toBe(refusal(path.join(home, 'pub2')));
      expect([existsSync(path.join(home, 'safe', 'cfg', 'izzy-ds')), existsSync(path.join(home, 'pub2', 'cfg', 'izzy-ds'))]).toEqual([false, false]);
    } finally {
      for (const d of ['pub', 'pub2']) chmodSync(path.join(home, d), 0o755);
    }
  });

  it('/tmp, root-owned and sticky, still works', async () => {
    const { tempDir } = await import('../helpers/temp.js');
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-r16-c-', '/tmp'), 'c1234') };
    expect(statSync(await ensureUserStateDir(env)).uid).toBe(me);
  });
});

describe.skipIf(!posix)("--adopt's checks, before any write, and what it takes over", () => {
  it('a starter that can be reached (another per-user folder of this uid, its record there): refused with that way out, nothing made', async () => {
    const plan = await stoppedTwoSteps();
    const dir = stateOf(f.env);
    expect(message(await outcome(adoptPending(f.root, otherEnv())))).toBe(
      `${head(IN_JOURNAL, plan.digest, me, dir, '')}run env XDG_CONFIG_HOME=${path.dirname(dir)} ${cliAt(f.root)} apply --rollback; ${ELSEWHERE}`,
    );
    expect([existsSync(path.join(f.home, 'other')), read('docs/x.md')]).toEqual([false, 'x2\n']);
  });

  it("a live run holding the lock in the recorded folder: refused, from another folder too; once it is gone, --adopt finishes", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    mkdirSync(lock);
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.ppid, startedAt: '2026-11-05T09:00:00.000Z', host: hostname() }) + '\n'); // a live process
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toBe(`${head(IN_JOURNAL, plan.digest, me, stateOf(f.env), NO_LONGER)}${ELSEWHERE}; ${ADOPT()}`);
    expect(message(await outcome(adoptPending(f.root, otherEnv())))).toMatch(/^another izzy-ds apply is running in this repo \(pid \d+, started 2026-11-05T09:00:00.000Z\); /);
    expect([existsSync(path.join(f.home, 'other')), read('docs/x.md')]).toEqual([false, 'x2\n']);
    rmSync(lock, { recursive: true });
    expect(sorted(await adoptPending(f.root, otherEnv()))).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  for (const [what, edit] of [
    ["another digest's", (t: Record<string, unknown>) => ({ ...t, id: `sha256:${'e'.repeat(64)}` })],
    ['a copy outside its own staging folder', (t: Record<string, unknown>) => ({ ...t, backups: { ...(t.backups as object), 'docs/x.md': `.izzy-ds/staging/${'e'.repeat(64)}/docs/x.md` } })],
    ['not JSON', () => '{ not json'],
  ] as const) {
    it(`staging's copy of the steps that is ${what}: trusted for nothing, so nothing is restored and each copy is listed`, async () => {
      const plan = await stoppedTwoSteps();
      rmSync(pendingRecordPath(f.env));
      const file = at(backupPath(plan.digest, '.izzy-ds/transaction.json'));
      const changed = edit(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
      writeFileSync(file, typeof changed === 'string' ? changed : JSON.stringify(changed, null, 2));
      expect(message(await outcome(adoptPending(f.root, f.env)))).toMatch(new RegExp(`^${stagingDir(plan.digest)} holds copies from an apply \\(${plan.digest}\\) but no record of its steps`));
      expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
    });
  }

  it('a journal that records no starter (from before round 13), its record lost: --adopt takes it over', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const j = await loadJournal(f.root);
    const { uid: _u, user: _n, gid: _g, stateDir: _d, stateId: _i, ...older } = j.pending!;
    await saveJournal(f.root, { ...j, pending: older });
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      `${JOURNAL_PATH} records an apply in progress (${plan.digest}) that wasn't started on this machine; izzy-ds resumes or rolls back only its own transactions, ` +
        `so nothing was changed: ${ELSEWHERE}; ${ADOPT()}`,
    );
    expect(sorted(await adoptPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md'), (await loadJournal(f.root)).pending]).toEqual(['x\n', null, null]);
  });

  // Round 17, row 5 changes this: a folder the journal doesn't name is listed and kept, never taken over; two are both listed
  it('a staging folder no record or owner.json claims (from before round 13): named with --adopt, which lists and keeps it; two are both listed', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    rmSync(at(backupPath(plan.digest, '.izzy-ds/owner.json')));
    const notes: string[] = [];
    expect(await rollbackPending(f.root, f.env, { note: (n) => notes.push(n) })).toEqual([]);
    expect(notes).toEqual([
      `${stagingDir(plan.digest)} holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) has it pending, run ${cliAt(f.root)} apply --rollback --adopt`,
    ]);
    const second = `.izzy-ds/staging/${'e'.repeat(64)}`;
    mkdirSync(at(`${second}/docs`), { recursive: true });
    writeFileSync(at(`${second}/docs/x.md`), 'old\n');
    const said = message(await outcome(adoptPending(f.root, f.env)));
    for (const s of [stagingDir(plan.digest), second]) expect(said).toContain(`${s} holds copies from an apply (sha256:${s.slice(-64)}) that no record of this user's claims`);
    expect([read('docs/x.md'), read('docs/new/a.md'), read(`${second}/docs/x.md`)]).toEqual(['x2\n', 'a\n', 'old\n']);
    expect(await rollbackPending(f.root, f.env, { note: (n) => notes.push(n) })).toEqual([]);
    expect(notes).toHaveLength(1); // both kept now: no note names them again
  });

  it('the CLI: --adopt goes with --rollback; `izzy-ds apply --rollback --adopt` reports what it restored', async () => {
    await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const alone = fakeIO(f.root, f.env);
    expect(await applyCommand({ adopt: true }, alone)).toBe(2);
    expect(alone.stderr.join('')).toBe('izzy-ds apply: --adopt goes only with --rollback (apply --rollback --adopt)\n');
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true, adopt: true }, io)).toBe(0);
    expect(io.stdout.join('')).toBe('izzy-ds apply --rollback: restored 2 files\n  docs/new/a.md\n  docs/x.md\n');
  });
});

describe.skipIf(!posix)('row 8: the surviving mutants', () => {
  it("W6: a link on the way pointed elsewhere between two levels: nothing is made where it leads now", async () => {
    for (const d of ['x', 'y']) mkdirSync(path.join(f.home, d), { mode: 0o700 });
    symlinkSync(path.join(f.home, 'x'), path.join(f.home, 'lnk'));
    const env = { XDG_CONFIG_HOME: path.join(f.home, 'lnk', 'a', 'b') };
    const fsp = (await import('node:fs')).promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const { syncBuiltinESMExports } = await import('node:module');
    const real = fsp.mkdir!;
    const made: string[] = [];
    fsp.mkdir = async (...args: unknown[]) => {
      const r = await real(...args);
      made.push(String(args[0]));
      if (made.length === 1) {
        rmSync(path.join(f.home, 'lnk'));
        symlinkSync(path.join(f.home, 'y'), path.join(f.home, 'lnk'));
      }
      return r;
    };
    syncBuiltinESMExports();
    try {
      expect(message(await outcome(ensureUserStateDir(env)))).toMatch(/changed while izzy-ds was checking the way to its per-user folder/);
    } finally {
      fsp.mkdir = real;
      syncBuiltinESMExports();
    }
    expect(made.filter((p) => p.startsWith(realpathSync.native(path.join(f.home, 'y'))))).toEqual([]);
  });

  it("W16: a passwd entry is taken only when its own uid field is the one asked for", () => {
    const passwdName = (userDir as unknown as { passwdName: (t: string, u: number) => string | null }).passwdName;
    const text = '## comment\n1001:x:5:5::/:/bin/sh\nroot:x:0:0::/root:/bin/sh\nother:x:1001:1001::/:/bin/sh\n';
    expect([passwdName(text, 1001), passwdName(text, 0), passwdName(text, 4242)]).toEqual(['other', 'root', null]);
  });
});
