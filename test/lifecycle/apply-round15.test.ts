import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { adoptPending, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { assertStateHomeYours, ensureUserStateDir, pendingRecordPath, shellWord, userStateDir, userStateDirIfAny } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt, pinned } from './helpers/printed.js';

// Task 3, round 15 (task-3-round15.md), the round-14 re-reviewer's findings (r14-review/findings.md in the ledger). Every
// repo, folder, plan, record and file below is a test input. As in rounds 13 and 14, "another run" here is the same uid with
// another per-user folder (XDG_CONFIG_HOME), and the `uid` parameter of the per-user folder checks stands in for another
// user where no test here can chown; root, sudo and other uids run as real root in apply-sudo.test.ts.
let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
});
let onExit = () => undefined as void;
afterEach(async () => {
  onExit();
  onExit = () => undefined;
  undo();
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
// the per-user folder a transaction records: its parent's real path, then its own name
const stateOf = (env: NodeJS.ProcessEnv) => path.join(realpathSync.native(path.dirname(userStateDir(env))), 'izzy-ds');
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
const homeRefusal = (folder: string, owner: number, uid: number) => `${folder} belongs to uid ${owner}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${uid} owns`;
const mode = (p: string) => (existsSync(p) ? (lstatSync(p).mode & 0o777).toString(8).padStart(4, '0') : 'absent');
// Row 3: the refusal when the transaction's record is lost (`lost`), or it is another run's (`other`): who began it, where
// its record was, and why it can't be used here; for `lost`, both ways out. Round 16 changes the second: never row 4's
// numbered steps by hand (followed in a shell they overwrote team edits and went through links), but --adopt.
const head = (id: string, owner: number, dir: string, why: string) =>
  `${JOURNAL_PATH} records an apply in progress (${id}) that uid ${owner} began, with its record in ${dir}${why}; izzy-ds finishes a transaction only as the ` +
  'uid that began it, from that record, so nothing was changed: ';
const LOST_WAYS = () => `${ELSEWHERE}; if that run, container or machine is gone for good, run ${cliAt(f.root)} apply --rollback --adopt`;
const MISSING = ", which isn't here";
const ANOTHER = ", which isn't the folder that held it when the apply began";
const NO_LONGER = ', which no longer holds it';

// docs/x.md edited and docs/new/a.md made by a run (with `env`'s per-user folder) stopped after both steps
async function stoppedTwoSteps(env: NodeJS.ProcessEnv = f.env): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned(as(env), draft('init', [editX, createA]));
  await beginTransaction(f.root, plan, env);
  for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(as(env), plan));
  return plan;
}
// After --adopt: both files as before the apply, nothing of the apply's left, and planning works again.
async function undone(): Promise<void> {
  expect([read('docs/x.md'), read('docs/new/a.md'), existsSync(at('docs/new')), existsSync(at('.izzy-ds/staging'))]).toEqual(['x\n', null, false, false]);
  expect((await loadJournal(f.root)).pending).toBeNull();
  expect(await rollbackPending(f.root, f.env)).toEqual([]);
  expect((await planned(f, draft('init', [editX], { phase: 'after' }))).digest).toMatch(/^sha256:/);
}

// A fs.promises call wrapped for one test: `before` runs ahead of each call (it may change the disk, as another uid would).
async function hooked<T>(op: 'mkdir' | 'stat' | 'rename', before: (args: unknown[]) => Promise<void> | void, run: () => Promise<T>): Promise<T> {
  const fsp = (await import('node:fs')).promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const { syncBuiltinESMExports } = await import('node:module');
  const real = fsp[op]!;
  fsp[op] = async (...args: unknown[]) => {
    await before(args);
    return real(...args);
  };
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    fsp[op] = real;
    syncBuiltinESMExports();
  }
}

describe.skipIf(!posix)('row 1 (I-1): mayUse checks the per-user folder as written and as it resolves; the sticky exception is root-owned only', () => {
  // `other`: the uid parameter, standing in for another user; every folder below is this test's (this uid's)
  const other = me + 1;
  it("V3a's shape: XDG_CONFIG_HOME a link to a sticky, world-writable folder another uid owns is refused at the start, nothing made", async () => {
    const pub = tempDir('izzy-r15-pub-', '/tmp');
    chmodSync(pub, 0o1777);
    symlinkSync(pub, path.join(f.home, 'cfglink'));
    const linked = { XDG_CONFIG_HOME: path.join(f.home, 'cfglink') };
    expect(message(await outcome(ensureUserStateDir(linked, process.platform, other)))).toBe(homeRefusal(realpathSync.native(pub), me, other));
    expect(existsSync(path.join(pub, 'izzy-ds'))).toBe(false);
    // the folder that would hold izzy-ds missing, inside that sticky folder: the nearest folder that exists isn't root's
    const inside = { XDG_CONFIG_HOME: path.join(pub, 'cfg') };
    expect(message(await outcome(ensureUserStateDir(inside, process.platform, other)))).toBe(homeRefusal(realpathSync.native(pub), me, other));
    expect(existsSync(path.join(pub, 'cfg'))).toBe(false);
  });

  it("the folder that holds izzy-ds may not itself be the sticky exception: XDG_CONFIG_HOME=/tmp is refused (it is root's)", async () => {
    // read only: the decision alone
    expect(message(await outcome(assertStateHomeYours({ XDG_CONFIG_HOME: '/tmp' }, process.platform, me)))).toBe(homeRefusal(realpathSync.native('/tmp'), 0, me));
  });

  it('/tmp/c1234 for its own uid still works: a missing folder under the root-owned sticky /tmp is made, the run\'s own, and used again', async () => {
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-r15-c-', '/tmp'), 'c1234') };
    const dir = await ensureUserStateDir(env);
    expect([statSync(dir).uid, mode(dir), statSync(path.dirname(dir)).uid]).toEqual([me, '0700', me]);
    expect(await ensureUserStateDir(env)).toBe(dir);
  });

  it('V7: the read-only check applies it too: a missing per-user folder under a HOME another uid owns is refused, not read as "no record"', async () => {
    const env = { XDG_CONFIG_HOME: path.join(f.home, 'cfg-missing') };
    expect(message(await outcome(userStateDirIfAny(env, process.platform, other)))).toBe(homeRefusal(realpathSync.native(f.home), me, other));
    expect(existsSync(path.join(f.home, 'cfg-missing'))).toBe(false);
  });
});

describe.skipIf(!posix)('row 2 (M-2): the folders are made along the path that was checked, and checked again after', () => {
  const other = me + 1;
  it('the swap between the check and the create: a folder another uid makes where the run is about to make one stops it, with nothing made in it', async () => {
    // /tmp (root's, sticky, world-writable) is the nearest folder, so the check passes; then "another uid" (this test)
    // makes the folder the run is about to make, as race2.sh's loop does
    const base = path.join('/tmp', `izzy-r15-race-${process.pid}-${Date.now()}`);
    const env = { XDG_CONFIG_HOME: path.join(base, 'x') };
    const swapped = { done: false };
    try {
      const said = await hooked(
        'mkdir',
        (args) => {
          const p = String(args[0]);
          if (!swapped.done && (p.startsWith(base) || p.startsWith(path.join(realpathSync.native('/tmp'), path.basename(base))))) {
            swapped.done = true;
            mkdirSync(base);
          }
        },
        () => outcome(ensureUserStateDir(env, process.platform, other)),
      );
      expect(swapped.done).toBe(true);
      expect(message(said)).toBe(homeRefusal(realpathSync.native(base), me, other));
      expect(existsSync(path.join(base, 'x'))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('the path as written leads elsewhere once the folders are made: refused, and each empty folder the run made is removed', async () => {
    // XDG_CONFIG_HOME through a link of this user's; the folders are made where it led when checked (x/cfg), then the link
    // is pointed elsewhere before the last check
    for (const d of ['x', path.join('y', 'cfg', 'izzy-ds')]) mkdirSync(path.join(f.home, d), { recursive: true, mode: 0o700 });
    symlinkSync(path.join(f.home, 'x'), path.join(f.home, 'lnk'));
    const env = { XDG_CONFIG_HOME: path.join(f.home, 'lnk', 'cfg') };
    const dir = userStateDir(env);
    const moved = { done: false };
    const said = await hooked(
      'stat',
      (args) => {
        if (!moved.done && String(args[0]) === dir) {
          moved.done = true;
          rmSync(path.join(f.home, 'lnk'));
          symlinkSync(path.join(f.home, 'y'), path.join(f.home, 'lnk'));
        }
      },
      () => outcome(ensureUserStateDir(env)),
    );
    expect(moved.done).toBe(true);
    expect(message(said)).toBe(`${dir} changed while izzy-ds was checking the way to its per-user folder ${dir}; run the command again`);
    // what it made, at x/cfg, is gone again; the folder the link leads to now is untouched
    expect([existsSync(path.join(f.home, 'x', 'cfg')), existsSync(path.join(f.home, 'y', 'cfg', 'izzy-ds'))]).toEqual([false, true]);
  });

  it('a folder that vanishes while it is checked gives a clean refusal, never a raw ENOENT', async () => {
    const base = tempDir('izzy-r15-vanish-', '/tmp');
    const real = realpathSync.native(base);
    const env = { XDG_CONFIG_HOME: path.join(base, 'x', 'y') };
    const gone = { done: false };
    const said = await hooked(
      'stat',
      (args) => {
        if (!gone.done && String(args[0]) === real) {
          gone.done = true;
          rmdirSync(base); // another process removes it between the lookups
        }
      },
      () => outcome(ensureUserStateDir(env)),
    );
    expect(gone.done).toBe(true);
    expect(said).toMatchObject({ name: 'PlanError', code: 'user-dir' });
    expect(message(said)).toBe(`${real} changed while izzy-ds was checking the way to its per-user folder ${userStateDir(env)}; run the command again`);
    expect(existsSync(path.join(base, 'x'))).toBe(false);
  });
});

describe.skipIf(!posix)('row 3 (M-1, N-3): ownerOf decides whose transaction it is, from the recorded uid and the recorded folder\'s identity', () => {
  it("P-lost-own: the owner's own run, its per-user folder lost: both ways out, and --adopt restores both files", async () => {
    const A = { XDG_CONFIG_HOME: path.join(f.home, 'tmp-cfg') };
    const plan = await stoppedTwoSteps(A);
    const dir = stateOf(A);
    rmSync(path.join(f.home, 'tmp-cfg'), { recursive: true });
    const expected = `${head(plan.digest, me, dir, MISSING)}${LOST_WAYS()}`;
    expect(message(await outcome(rollbackPending(f.root, A)))).toBe(expected);
    // another per-user folder of the same uid gets the same two ways out; nothing is made by either
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toBe(expected);
    expect([existsSync(path.join(f.home, 'tmp-cfg')), existsSync(path.join(f.home, 'other'))]).toEqual([false, false]);
    expect(message(await outcome(applyPlan(f.root, applyOpts(as(A), plan))))).toBe(expected);
    expect(sorted(await adoptPending(f.root, A))).toEqual(['docs/new/a.md', 'docs/x.md']);
    await undone();
  });

  it("E6's shape (N-3): the recorded folder's parent now a link to another folder: both ways out, never the owner's own command again", async () => {
    const A = { XDG_CONFIG_HOME: path.join(f.home, 'a') };
    const plan = await stoppedTwoSteps(A);
    const dir = stateOf(A);
    renameSync(path.join(f.home, 'a'), path.join(f.home, 'a.moved'));
    mkdirSync(path.join(f.home, 'b', 'izzy-ds'), { recursive: true, mode: 0o700 });
    symlinkSync(path.join(f.home, 'b'), path.join(f.home, 'a'));
    const expected = `${head(plan.digest, me, dir, ANOTHER)}${LOST_WAYS()}`;
    const said = message(await outcome(rollbackPending(f.root, A)));
    expect(said).toBe(expected);
    expect(said).not.toContain(`run env XDG_CONFIG_HOME=${path.dirname(dir)} ${cliAt(f.root)} apply --rollback`);
    expect(message(await outcome(rollbackPending(f.root, { XDG_CONFIG_HOME: path.join(f.home, 'b') })))).toBe(expected);
    // its folder put back where it was: the owner finishes
    rmSync(path.join(f.home, 'a'));
    renameSync(path.join(f.home, 'a.moved'), path.join(f.home, 'a'));
    expect(sorted(await rollbackPending(f.root, A))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', null]);
  });

  it("the record gone from a folder that is still the recorded one: the owner gets both ways out, never round 12's \"set pending to null\"", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const expected = `${head(plan.digest, me, stateOf(f.env), NO_LONGER)}${LOST_WAYS()}`;
    const said = message(await outcome(rollbackPending(f.root, f.env)));
    expect(said).toBe(expected);
    expect(said).not.toContain('Finish or undo it where it started');
    expect(sorted(await adoptPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    await undone();
  });
});

// Round 16 changes row 4: its steps by hand are gone; the same stops finish through --adopt, from staging's copy of the
// steps, which puts the manifest back and removes the folders the apply created as --rollback does.
describe.skipIf(!posix)('row 4 (N-2): --adopt puts the manifest back too, and removes the folders the apply created', () => {
  it("N-2's shape: stopped after the manifest save, the per-user folder lost; --adopt, as printed: the manifest back, no conflict, no empty folder", async () => {
    const D = '.claude/skills/izzy-ds';
    const OLD = 'old playbook\n';
    await writeRepoFile(f.root, `${D}/old.md`, OLD);
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [`${D}/old.md`]: { digest: sha256(OLD), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
    const steps: ApplyStep[] = [
      { kind: 'delete', path: `${D}/old.md`, digest: sha256(OLD), description: 'retired' },
      { kind: 'create', path: `${D}/new.md`, contents: 'new playbook\n', owner: 'kit', source: 'skills/izzy-ds/new.md' },
      { kind: 'create', path: `${D}/more/next.md`, contents: 'next playbook\n', owner: 'kit', source: 'skills/izzy-ds/more/next.md' },
    ];
    const plan = await planned(f, draft('update', steps));
    const manifestBefore = read(MANIFEST_PATH);
    const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
    const manifestSaved = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith('.izzy-ds/manifest.json') && !(a[1] ?? '').includes('staging');
    expect((await stopAt(scope, { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), manifestSaved)).stopped).toBe(true);
    expect([(await loadJournal(f.root)).pending !== null, read(MANIFEST_PATH) !== manifestBefore]).toEqual([true, true]);
    const dir = stateOf(f.env);
    rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(`${head(plan.digest, me, dir, MISSING)}${LOST_WAYS()}`);
    expect(sorted(await adoptPending(f.root, f.env))).toEqual([`${D}/more/next.md`, `${D}/new.md`, `${D}/old.md`, MANIFEST_PATH]);
    expect([read(MANIFEST_PATH) === manifestBefore, read(`${D}/old.md`), existsSync(at(`${D}/new.md`)), existsSync(at(`${D}/more`)), existsSync(at('.izzy-ds/staging'))]).toEqual([
      true,
      OLD,
      false,
      false,
      false,
    ]);
    expect((await planned(f, draft('update', steps, { phase: 'again' }))).conflicts).toEqual([]);
  });
});

// Round 16 changes this one too: from a staging folder alone, --adopt takes the transaction over from staging's copy of the
// steps (an owner.json from before round 15 records no copies, and none is needed); with no copy of the steps, see
// apply-round16.test.ts (nothing restored, each copy listed, the folder never swept). Round 17, row 5 changes it again: with
// the journal lost, no `pending` ties staging's copy of the steps to a run, so --adopt lists the copies and keeps the folder,
// restoring nothing (apply-round17.test.ts); with the journal there, it restores both files.
describe.skipIf(!posix)('row 4: from a staging folder alone, --adopt restores what it holds', () => {
  it("an owner.json from before round 15 (it records no copies), the per-user folder lost: --adopt restores both files", async () => {
    const A = { XDG_CONFIG_HOME: path.join(f.home, 'a') };
    const plan = await stoppedTwoSteps(A);
    const id = plan.digest;
    const file = at(backupPath(id, '.izzy-ds/owner.json'));
    const { backups: _b, folders: _f, manifest: _m, ...older } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify(older, null, 2));
    const dir = stateOf(A);
    rmSync(path.join(f.home, 'a'), { recursive: true });
    const said = message(await outcome(rollbackPending(f.root, A)));
    expect(said).toBe(`${JOURNAL_PATH} records an apply in progress (${id}) that uid ${me} began, with its record in ${dir}${MISSING}; izzy-ds finishes a transaction only as the uid that began it, from that record, so nothing was changed: ${LOST_WAYS()}`);
    expect(sorted(await adoptPending(f.root, A))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md'), existsSync(at('docs/new')), existsSync(at('.izzy-ds/staging'))]).toEqual(['x\n', null, false, false]);
  });
});

describe.skipIf(!posix)('row 5 (N-1): modes under umask 077', () => {
  let was = 0o022;
  beforeEach(() => {
    was = process.umask();
  });
  afterEach(() => {
    process.umask(was);
  });

  it("every copy keeps its file's mode, the manifest's too, and --rollback restores a file the apply deleted with its mode", async () => {
    const D = '.claude/skills/izzy-ds';
    const OLD = 'old playbook\n';
    await writeRepoFile(f.root, `${D}/old.md`, OLD);
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [`${D}/old.md`]: { digest: sha256(OLD), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
    for (const p of [`${D}/old.md`, MANIFEST_PATH]) chmodSync(at(p), 0o644);
    const steps: ApplyStep[] = [
      { kind: 'delete', path: `${D}/old.md`, digest: sha256(OLD), description: 'retired' },
      { kind: 'create', path: `${D}/new.md`, contents: 'new\n', owner: 'kit', source: 'skills/izzy-ds/new.md' },
    ];
    const plan = await planned(f, draft('update', steps));
    process.umask(0o077);
    await beginTransaction(f.root, plan, f.env);
    for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
    // the copies: of the file the apply deleted, and of the manifest
    expect.soft([`${D}/old.md`, MANIFEST_PATH].map((p) => mode(at(backupPath(plan.digest, p))))).toEqual(['0644', '0644']);
    // the stopped apply rolled back: the file it deleted made again, with its mode
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual([`${D}/new.md`, `${D}/old.md`]);
    expect([read(`${D}/old.md`), mode(at(`${D}/old.md`)), mode(at(MANIFEST_PATH))]).toEqual([OLD, '0644', '0644']);
  });

  it('the journal and owner.json are 0644 before they are renamed into place, so no reader ever finds them 0600', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    process.umask(0o077);
    const seen: string[] = [];
    await hooked(
      'rename',
      (args) => {
        const to = String(args[1]);
        if (to.endsWith(`${path.sep}${JOURNAL_PATH.split('/').join(path.sep)}`) || to.endsWith(`${path.sep}.izzy-ds${path.sep}owner.json`)) {
          seen.push(`${path.basename(to)} ${mode(String(args[0]))}`);
        }
      },
      () => beginTransaction(f.root, plan, f.env),
    );
    expect(seen).toEqual(['owner.json 0644', 'journal.json 0644']);
  });
});

describe.skipIf(!posix)('row 6 (N-4): the way out names the user this machine has for the recorded uid, never a name from repo content', () => {
  // Round 16 changes this one: the owner's own record outranks an edited uid (row 1; apply-round16.test.ts, N3), and a way
  // out never names a folder mayUse refuses the uid it names (row 3). So the edit is shown to another run (another per-user
  // folder), with the journal naming a folder that run can't look into, as another uid's usually is.
  it("the journal's uid edited (its user name left): the way out names that uid's own account here, not the recorded name", async () => {
    const plan = await stoppedTwoSteps();
    const journal = JSON.parse(read(JOURNAL_PATH)!) as { pending: Record<string, unknown> };
    const closed = path.join(realpathSync.native(f.home), 'theirs');
    const dir = path.join(closed, 'cfg', 'izzy-ds');
    mkdirSync(dir, { recursive: true });
    writeFileSync(at(JOURNAL_PATH), JSON.stringify({ ...journal, pending: { ...journal.pending, uid: 4242, user: userInfo().username, stateDir: dir } }, null, 2));
    chmodSync(closed, 0o000);
    onExit = () => chmodSync(closed, 0o700);
    const setpriv = `sudo setpriv --reuid=4242 --regid=${process.getgid!()} --clear-groups env XDG_CONFIG_HOME=${path.dirname(dir)} ${pinned(f.root)} apply --rollback`;
    const way = process.platform === 'linux' ? `run ${setpriv}` : `run ${pinned(f.root)} apply --rollback as uid 4242, with XDG_CONFIG_HOME=${path.dirname(dir)}`;
    // round 18 (finding 4): the --adopt that can finish it is the owner's, from that folder
    const adopt = process.platform === 'linux' ? `run ${setpriv} --adopt` : `run ${pinned(f.root)} apply --rollback --adopt as uid 4242, with XDG_CONFIG_HOME=${path.dirname(dir)}`;
    const said = message(await outcome(rollbackPending(f.root, otherEnv())));
    // round 17, row 3: a folder this run can't read is never answered as reachable; --adopt is named too
    expect(said).toBe(`${head(plan.digest, 4242, dir, `, which uid ${me} can't read`)}${way}; ${ELSEWHERE}; if that run, container or machine is gone for good, ${adopt}`);
    expect(said).not.toContain(`sudo -u ${shellWord(userInfo().username)}`);
  });

  it('V12: no name recorded at all: the way out still names `sudo -u <name>`, the name this machine has for the uid', async () => {
    await stoppedTwoSteps();
    const journal = JSON.parse(read(JOURNAL_PATH)!) as { pending: Record<string, unknown> };
    const { user: _dropped, ...pending } = journal.pending;
    writeFileSync(at(JOURNAL_PATH), JSON.stringify({ ...journal, pending }, null, 2));
    // its own uid, from another per-user folder, under a sudo from another uid
    const said = message(await outcome(rollbackPending(f.root, { ...otherEnv(), SUDO_UID: String(me + 1) })));
    expect(said).toContain(`: run sudo -u ${shellWord(userInfo().username)} env XDG_CONFIG_HOME=${path.dirname(stateOf(f.env))} ${pinned(f.root)} apply --rollback; ${ELSEWHERE}`);
  });
});

describe.skipIf(!posix)('row 8: tests for the surviving mutants', () => {
  it("V20: SUDO_UID equal to the run's own uid isn't a sudo from another uid: no `sudo -u` named", async () => {
    await stoppedTwoSteps();
    const said = message(await outcome(rollbackPending(f.root, { ...otherEnv(), SUDO_UID: String(me) })));
    expect(said).toContain(`: run env XDG_CONFIG_HOME=${path.dirname(stateOf(f.env))} ${cliAt(f.root)} apply --rollback; ${ELSEWHERE}`);
    expect(said).not.toContain('sudo -u');
  });
});
