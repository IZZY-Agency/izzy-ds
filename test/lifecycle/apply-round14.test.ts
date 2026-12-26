import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { adoptPending, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { applyConfirmation } from '../../src/lifecycle/plan/consent.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { assertStateHomeYours, ensureUserStateDir, userStateDir } from '../../src/lifecycle/user-dir.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt, pinned } from './helpers/printed.js';
import { onMac } from '../helpers/mac-only.js';
import { saveJournal } from './helpers/journal.js';

// Task 3, round 14 (task-3-round14.md), the round-13 re-reviewer's findings (r13-review/findings.md in the ledger). Every
// repo, folder, plan, record and file below is a test input. As in round 13, "another run" here is the same uid with
// another per-user folder (XDG_CONFIG_HOME); other uids, root, sudo and setpriv run as real root in apply-sudo.test.ts, and
// the `uid` parameter of the user-dir checks stands in for another user where no test here can chown.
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
const sorted = (r: unknown) => [...(r as string[])].sort();
const me = process.getuid?.() ?? -1;
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const as = (env: NodeJS.ProcessEnv): Fixture => ({ ...f, env });
const otherEnv = () => ({ XDG_CONFIG_HOME: path.join(f.home, 'other') });
const stateOf = (env: NodeJS.ProcessEnv) => path.join(realpathSync.native(path.dirname(userStateDir(env))), 'izzy-ds');
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
const homeRefusal = (folder: string, owner: number, uid: number) => `${folder} belongs to uid ${owner}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${uid} owns`;
// round 16 changes this note: never an invitation to delete a folder that holds copies; --adopt is its way out
const unclaimed = (id: string) =>
  `${stagingDir(id)} holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) has it pending, run ${cliAt(f.root)} apply --rollback --adopt`;

// docs/x.md edited and docs/new/a.md made by a run (with `env`'s per-user folder) stopped after both steps
async function stoppedTwoSteps(env: NodeJS.ProcessEnv = f.env): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned(as(env), draft('init', [editX, createA]));
  await beginTransaction(f.root, plan, env);
  for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(as(env), plan));
  return plan;
}

describe.skipIf(!posix)('row 1 (I-1): rule 1(c) checks the folder that will hold izzy-ds, as it resolves', () => {
  // `other`: the uid parameter, standing in for another user; every folder below is this test's (this uid's)
  const other = me + 1;
  it('a missing XDG_CONFIG_HOME, a missing nested one, a missing HOME: the nearest folder that exists is named, and nothing is made', async () => {
    const cases: [NodeJS.ProcessEnv, string][] = [
      [{ XDG_CONFIG_HOME: path.join(f.home, 'newcfg') }, f.home],
      [{ XDG_CONFIG_HOME: path.join(f.home, 'config', 'sub', 'cfg') }, path.join(f.home, 'config')],
      [{ HOME: path.join(f.home, 'nohome') }, f.home],
    ];
    mkdirSync(path.join(f.home, 'config'), { recursive: true });
    for (const [env, folder] of cases) {
      expect(message(await outcome(ensureUserStateDir(env, process.platform, other)))).toBe(homeRefusal(realpathSync.native(folder), me, other));
    }
    for (const made of ['newcfg', 'config/sub', 'nohome']) expect(existsSync(path.join(f.home, made))).toBe(false);
  });

  it("a link to another uid's folder is refused by the folder it resolves to (S12's shape: refused at the start, so no loop)", async () => {
    mkdirSync(path.join(f.home, 'real'));
    symlinkSync(path.join(f.home, 'real'), path.join(f.home, 'linked'));
    const env = { XDG_CONFIG_HOME: path.join(f.home, 'linked') };
    expect(message(await outcome(ensureUserStateDir(env, process.platform, other)))).toBe(homeRefusal(realpathSync.native(path.join(f.home, 'real')), me, other));
    expect(existsSync(path.join(f.home, 'real', 'izzy-ds'))).toBe(false);
    // and a link that leads nowhere, on the way to a missing folder, is named by its own path when another uid owns it
    symlinkSync(path.join(f.home, 'nowhere'), path.join(f.home, 'dangling'));
    expect(message(await outcome(ensureUserStateDir({ XDG_CONFIG_HOME: path.join(f.home, 'dangling', 'cfg') }, process.platform, other)))).toBe(
      homeRefusal(path.join(f.home, 'dangling'), me, other),
    );
  });

  it('above the nearest folder, only root may own a folder too; a sticky, world-writable folder (/tmp) is the exception for the nearest', async () => {
    // the nearest folder sticky and world-writable, but another uid's (this test's, as `other` sees it). Round 15, row 1
    // changes this: the sticky exception covers only a folder root owns (its owner can rename what is in it), so that folder
    // itself is named now, before the folder above it (round 14 passed it and named the folder above)
    mkdirSync(path.join(f.home, 'shared'));
    chmodSync(path.join(f.home, 'shared'), 0o1777);
    expect(message(await outcome(assertStateHomeYours({ XDG_CONFIG_HOME: path.join(f.home, 'shared', 'cfg') }, process.platform, other)))).toBe(
      homeRefusal(realpathSync.native(path.join(f.home, 'shared')), me, other),
    );
    // a root-owned folder that isn't sticky (/usr), the nearest: not one this run can own anything in
    expect(message(await outcome(assertStateHomeYours({ XDG_CONFIG_HOME: '/usr/izzy-ds-r14-missing/cfg' }, process.platform, other)))).toBe(homeRefusal('/usr', 0, other));
    // /tmp: sticky and world-writable, what the run makes there is its own (`docker run --user 1234` with XDG_CONFIG_HOME=/tmp/…)
    expect(await assertStateHomeYours({ XDG_CONFIG_HOME: '/tmp/izzy-ds-r14-missing/cfg' }, process.platform, other)).toBeUndefined();
    expect(existsSync('/tmp/izzy-ds-r14-missing')).toBe(false);
  });
});

describe.skipIf(!posix)("row 2 (M-1): the CLI's apply runs the transaction gate first, and a check that only reads makes no folder", () => {
  it("P-cli: `izzy-ds apply --yes` and `--rollback` from another per-user folder name row 1(b)'s way out, and make no per-user folder", async () => {
    const plan = await stoppedTwoSteps();
    const io = fakeIO(f.root, otherEnv());
    expect(await applyCommand({ yes: true }, io)).toBe(2);
    const dir = stateOf(f.env);
    const way = `run env XDG_CONFIG_HOME=${path.dirname(dir)} ${cliAt(f.root)} apply --rollback; ${ELSEWHERE}`;
    expect(io.stderr.join('')).toBe(
      `izzy-ds apply: ${JOURNAL_PATH} records an apply in progress (${plan.digest}) that uid ${me} began, with its record in ${dir}; izzy-ds finishes a ` +
        `transaction only as the uid that began it, from that record, so nothing was changed: ${way}\n`,
    );
    const rb = fakeIO(f.root, otherEnv());
    expect(await applyCommand({ rollback: true }, rb)).toBe(2);
    expect(rb.stderr.join('')).toContain(way);
    expect(existsSync(path.join(f.home, 'other'))).toBe(false);
  });

  it('the consent check reads the per-user folder without making it: a missing folder holds no record', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    const fresh = { XDG_CONFIG_HOME: path.join(f.home, 'fresh') };
    expect(message(await outcome(applyConfirmation(f.root, plan, { isTTY: false, yes: true }, fresh)))).toBe('plan.json was not made by izzy-ds on this machine; re-run the command');
    expect(existsSync(path.join(f.home, 'fresh'))).toBe(false);
  });
});

describe.skipIf(!posix)("rows 4 and 5 (M-3, N-1): a run sweeps only what its own record claims; that record outranks owner.json", () => {
  it('P-dbl: journal.json and owner.json both lost: another run leaves the copies, naming them once; the owner restores both files', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(at(JOURNAL_PATH));
    rmSync(at(backupPath(plan.digest, '.izzy-ds/owner.json')));
    const said: string[] = [];
    expect(await rollbackPending(f.root, otherEnv(), { note: (s) => said.push(s) })).toEqual([]);
    expect(said).toEqual([unclaimed(plan.digest)]);
    expect(read(backupPath(plan.digest, 'docs/x.md'))).toBe('x\n');
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md'), existsSync(at('.izzy-ds/staging'))]).toEqual(['x\n', null, false]);
  });

  it("P-own: owner.json edited to name another folder: the owner's own record wins, it finishes, and its staging is cleaned", async () => {
    const plan = await stoppedTwoSteps();
    const o = at(backupPath(plan.digest, '.izzy-ds/owner.json'));
    writeFileSync(o, readFileSync(o, 'utf8').replace(/"stateDir": "[^"]*"/, '"stateDir": "/nonexistent-r14/izzy-ds"'));
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
    expect((await planned(f, draft('init', [editX], { phase: 'again' }))).digest).toMatch(/^sha256:/); // nothing blocks after
  });

  it("P-own, the journal lost too: the owner's record holds the digest, so it rolls back from it", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(at(JOURNAL_PATH));
    const o = at(backupPath(plan.digest, '.izzy-ds/owner.json'));
    writeFileSync(o, readFileSync(o, 'utf8').replace(/"uid": \d+/, `"uid": ${me + 1}`));
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
  });
});

describe.skipIf(!posix)("row 4: a begin writes its record before any staging folder, so its own --rollback can always sweep it", () => {
  it('stopped right after owner.json, the first staging write: --rollback restores nothing, removes the folder and names nothing', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
    const ownerWritten = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith(`${path.sep}.izzy-ds${path.sep}owner.json`);
    expect((await stopAt(scope, { n: 1, after: true }, () => beginTransaction(f.root, plan, f.env), ownerWritten)).stopped).toBe(true);
    expect(existsSync(at(stagingDir(plan.digest)))).toBe(true);
    const said: string[] = [];
    expect(await rollbackPending(f.root, f.env, { note: (s) => said.push(s) })).toEqual([]);
    expect([said, existsSync(at('.izzy-ds/staging')), read('docs/x.md')]).toEqual([[], false, 'x\n']);
  });
});

describe.skipIf(!posix)('row 4: an applied plan whose staging no record of this user claims', () => {
  it('the already-applied clean-up leaves it, naming it once', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    // another run of the same plan was killed in its clean-up: its copies, claimed by no record of this user's
    await writeRepoFile(f.root, backupPath(plan.digest, 'docs/x.md'), 'x\n');
    await writeRepoFile(f.root, '.izzy-ds/plan.json', JSON.stringify(plan));
    const said: string[] = [];
    expect(await applyPlan(f.root, applyOpts(f, plan, { note: (s) => said.push(s) }))).toMatchObject({ status: 'already-applied' });
    expect([said, read(backupPath(plan.digest, 'docs/x.md'))]).toEqual([[unclaimed(plan.digest)], 'x\n']);
  });
});

describe.skipIf(!posix)('row 6 (N-2): R1 and R21', () => {
  it("R1: an owner.json naming another digest isn't this staging folder's owner: it claims nothing, and blocks nothing", async () => {
    const A = { XDG_CONFIG_HOME: path.join(f.home, 'a') };
    const plan = await stoppedTwoSteps(A);
    rmSync(at(JOURNAL_PATH));
    const o = at(backupPath(plan.digest, '.izzy-ds/owner.json'));
    writeFileSync(o, readFileSync(o, 'utf8').replace(plan.digest, `sha256:${'e'.repeat(64)}`));
    // another run: the folder is unclaimed, so planning goes on (it never sweeps)
    expect((await planned(f, draft('init', [editY], { phase: 'other' }))).digest).toMatch(/^sha256:/);
    expect(read(backupPath(plan.digest, 'docs/x.md'))).toBe('x\n');
  });

  it("R21: a recorded folder whose parent is now a file can be seen to be missing (ENOTDIR): \"finish it there\", or --adopt", async () => {
    const A = { XDG_CONFIG_HOME: path.join(f.home, 'a') };
    const plan = await stoppedTwoSteps(A);
    const dir = stateOf(A);
    rmSync(path.join(f.home, 'a'), { recursive: true });
    writeFileSync(path.join(f.home, 'a'), 'a file where the folder was\n');
    // round 16 changes this expectation: --adopt, never round 15's steps by hand; followed, it finishes the rollback
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(
      `${JOURNAL_PATH} records an apply in progress (${plan.digest}) that uid ${me} began, with its record in ${dir}, which isn't here; izzy-ds finishes a ` +
        `transaction only as the uid that began it, from that record, so nothing was changed: ${ELSEWHERE}; if that run, container or machine is gone for ` +
        `good, run ${cliAt(f.root)} apply --rollback --adopt`,
    );
    expect((await adoptPending(f.root, f.env)).sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect([read('docs/x.md'), read('docs/new/a.md'), (await loadJournal(f.root)).pending]).toEqual(['x\n', null, null]);
  });
});

describe.skipIf(!posix)('row 7 (N-3): the journal, owner.json and their folders are 0644 and 0755 whatever the umask; a copy keeps its mode', () => {
  it('under umask 077', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    chmodSync(at('docs/x.md'), 0o600);
    chmodSync(at('docs/y.md'), 0o755);
    const plan = await planned(f, draft('init', [editX, editY]));
    chmodSync(at('.izzy-ds'), 0o700); // as a planning run under umask 077 leaves it
    const was = process.umask(0o077);
    try {
      await beginTransaction(f.root, plan, f.env);
    } finally {
      process.umask(was);
    }
    const mode = (rel: string) => lstatSync(at(rel)).mode & 0o777;
    const hex = stagingDir(plan.digest);
    expect([JOURNAL_PATH, '.izzy-ds', '.izzy-ds/staging', hex, `${hex}/.izzy-ds`, `${hex}/.izzy-ds/owner.json`].map(mode)).toEqual([0o644, 0o755, 0o755, 0o755, 0o755, 0o644]);
    expect([mode(backupPath(plan.digest, 'docs/x.md')), mode(backupPath(plan.digest, 'docs/y.md'))]).toEqual([0o600, 0o755]);
  });
});

describe.skipIf(!posix)('rows 3 and 8 (M-2, N-4): the way out names the owner as a command can, and keeps sudo under sudo', () => {
  // a journal whose transaction another uid began, written by hand (a test input). Round 16, row 3 changes where its folder
  // is: never one mayUse refuses that uid (this test's own, which uid 1 may not use, now gets --adopt), but, as another uid's
  // per-user folder usually is, one this run can't look into (a folder of mode 000 above it): izzy-ds can't tell it is gone
  const foreign = async (owner: { uid: number; user?: string; gid?: number }) => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    const closed = path.join(realpathSync.native(f.home), 'theirs');
    const dir = path.join(closed, 'cfg', 'izzy-ds');
    mkdirSync(dir, { recursive: true });
    chmodSync(closed, 0o000);
    reopen = () => chmodSync(closed, 0o700);
    await saveJournal(f.root, { version: 1, entries: [], pending: { id: plan.digest, startedAt: '2026-11-03', done: [], backups: {}, stateDir: dir, ...owner } });
    return { plan, dir };
  };
  let reopen = () => undefined as void;
  afterEach(() => {
    reopen();
    reopen = () => undefined;
  });
  const head = (id: string, owner: number, dir: string, why = '') =>
    `${JOURNAL_PATH} records an apply in progress (${id}) that uid ${owner} began, with its record in ${dir}${why}; izzy-ds finishes a transaction only as the uid ` +
    'that began it, from that record, so nothing was changed: ';
  // Round 17, row 3 changes these two: a recorded folder this run can't look into is never answered as reachable, since its
  // record may be gone: the refusal says so, and names both ways out, the run as its owner and --adopt
  const UNREAD = `, which uid ${process.getuid?.()} can't read`;
  // Round 15, row 6 changes this: the name is the one this machine has for the recorded uid, never the recorded one (uid 1 is
  // `daemon` on macOS, Debian and Ubuntu), so a journal naming "o'brien" for it still gets `sudo -u daemon`
  it('a named user: sudo -u <the name this machine has for the uid>, never the recorded name', async () => {
    const { plan, dir } = await foreign({ uid: 1, user: "o'brien", gid: 1 });
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toBe(
      // round 18 (finding 4): the --adopt that can finish it is its owner's, from that folder (no other uid can check its lock)
      `${head(plan.digest, 1, dir, UNREAD)}run sudo -u daemon env XDG_CONFIG_HOME=${path.dirname(dir)} ${pinned(f.root)} apply --rollback; ${ELSEWHERE}; ` +
        `if that run, container or machine is gone for good, run sudo -u daemon env XDG_CONFIG_HOME=${path.dirname(dir)} ${pinned(f.root)} apply --rollback --adopt`,
    );
  });
  it("round 16, row 3: a recorded folder that uid may not use (this test's own, uid 1's journal): finish it there, or --adopt", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await ensureUserStateDir(f.env);
    const dir = stateOf(f.env);
    await saveJournal(f.root, { version: 1, entries: [], pending: { id: plan.digest, startedAt: '2026-11-03', done: [], backups: {}, stateDir: dir, uid: 1, gid: 1 } });
    const P = path.dirname(dir);
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toBe(
      `${JOURNAL_PATH} records an apply in progress (${plan.digest}) that uid 1 began, with its record in ${dir}, which uid 1 may not use (${P} belongs ` +
        `to uid ${process.getuid!()}); izzy-ds finishes a transaction only as the uid that began it, from that record, so nothing was changed: ${ELSEWHERE}; ` +
        `if that run, container or machine is gone for good, run ${cliAt(f.root)} apply --rollback --adopt`,
    );
  });
  it.runIf(onMac())('no passwd entry, and not Linux: as uid <n>, with XDG_CONFIG_HOME', async () => {
    const { plan, dir } = await foreign({ uid: 98765, gid: 98765 });
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toBe(
      `${head(plan.digest, 98765, dir, UNREAD)}run ${pinned(f.root)} apply --rollback as uid 98765, with XDG_CONFIG_HOME=${path.dirname(dir)}; ${ELSEWHERE}; ` +
        `if that run, container or machine is gone for good, run ${pinned(f.root)} apply --rollback --adopt as uid 98765, with XDG_CONFIG_HOME=${path.dirname(dir)}`,
    );
  });
  it('N-4: its own uid, another folder, under sudo from another uid (SUDO_UID): sudo -u <its name> stays', async () => {
    const plan = await stoppedTwoSteps();
    const dir = stateOf(f.env);
    expect(message(await outcome(rollbackPending(f.root, { ...otherEnv(), SUDO_UID: String(me + 1) })))).toBe(
      `${head(plan.digest, me, dir)}run sudo -u ${userInfo().username} env XDG_CONFIG_HOME=${path.dirname(dir)} ${pinned(f.root)} apply --rollback; ${ELSEWHERE}`,
    );
  });
});

// Round 16 changes this: the way out is --adopt, never steps by hand
describe.skipIf(!posix)('row 9 (N-5): the per-user folder lost here: --adopt, followed, finishes', () => {
  it('P-lost', async () => {
    const A = { XDG_CONFIG_HOME: path.join(f.home, 'tmp-cfg') };
    const plan = await stoppedTwoSteps(A);
    writeFileSync(at('docs/team.md'), "the team's own file\n");
    rmSync(path.join(f.home, 'tmp-cfg'), { recursive: true }); // a cleaned tmp
    const said = message(await outcome(rollbackPending(f.root, f.env)));
    expect(said).toContain(`${ELSEWHERE}; if that run, container or machine is gone for good, run ${cliAt(f.root)} apply --rollback --adopt`);
    expect((await adoptPending(f.root, f.env)).sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect(existsSync(at(stagingDir(plan.digest)))).toBe(false);
    expect([read('docs/x.md'), read('docs/new/a.md'), read('docs/team.md')]).toEqual(['x\n', null, "the team's own file\n"]);
    const again = await planned(f, draft('init', [editX], { phase: 'again' })); // nothing is pending any more
    expect(await applyPlan(f.root, applyOpts(f, again))).toMatchObject({ status: 'applied' });
  });
});
