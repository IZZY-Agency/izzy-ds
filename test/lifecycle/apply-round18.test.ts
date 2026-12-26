import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { adoptPending, applyPlan, applyStepAt, assertMayPlan, assertOwnState, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import { PlanError, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { followWays, locksOfStoppedRun, transcript, type Followed } from './helpers/follow.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

// Task 3, round 18: the round-17 focused review's findings (r17-review/findings.json in the ledger), the shapes that run as
// the developer alone. Each way out is followed with helpers/follow.ts, exactly as printed. The shapes that need root, sudo
// or another uid are in apply-sudo.test.ts. Every repo, folder, plan, record and file below is a test input.
// Only a test that spawns the CLI gets 180 s (SPAWNS); in-process tests keep vitest's 5 s. The hooks make a git repo: 60 s.
const SPAWNS = { timeout: 180_000 };
const HOOK = limit(60_000);
let f: Fixture;
let undo: () => void;
let reopen: (() => void)[] = [];
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
  reopen = [];
}, HOOK);
afterEach(async () => {
  undo();
  for (const r of reopen.splice(0).reverse()) r();
  await dropFixture(f);
}, HOOK);
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const posix = process.platform !== 'win32' && process.getuid !== undefined && process.getuid() !== 0;
async function stoppedTwoSteps(env: NodeJS.ProcessEnv = f.env): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned({ ...f, env }, draft('init', [editX, createA]));
  await beginTransaction(f.root, plan, env);
  for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts({ ...f, env }, plan));
  return plan;
}
const follow = (first = 'izzy-ds apply --rollback', env: NodeJS.ProcessEnv = f.env): Promise<Followed> =>
  followWays(f.root, first, { env, fresh: () => tempDir('izzy-ds-fresh-', f.home) });
const runs = (t: Followed) => t.hops.filter((h) => /izzy-ds apply/.test(h.cmd)).length;
// finished, and checked: nothing pending, --rollback finds nothing, planning isn't refused, a fresh --rollback exits 0
async function finished(t: Followed, hops: number): Promise<void> {
  expect(t.end, transcript(t)).toBe('finished');
  expect(runs(t), transcript(t)).toBeLessThanOrEqual(hops);
  expect((await loadJournal(f.root)).pending, transcript(t)).toBeNull();
  expect(await rollbackPending(f.root, f.env)).toEqual([]);
  await assertMayPlan(f.root, f.env);
  const again = await follow();
  expect([again.end, again.hops.length, again.hops[0]!.code], transcript(again)).toEqual(['finished', 1, 0]);
}
const rolledBack = () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', null]);

// Finding 6: a journal that doesn't parse (git's merge-conflict markers) or is a link, with the record lost: --adopt's re-read
// under the lock names its way out, and following it finishes.
describe.skipIf(!posix)("finding 6: --adopt over a journal that doesn't parse, or is a link", () => {
  const conflicted = () => {
    const ours = read('.izzy-ds/journal.json')!;
    writeFileSync(at('.izzy-ds/journal.json'), `<<<<<<< HEAD\n${ours}=======\n{\n  "version": 1,\n  "entries": [],\n  "pending": null\n}\n>>>>>>> main\n`);
  };
  for (const first of ['izzy-ds apply --rollback', 'izzy-ds apply --rollback --adopt'] as const) {
    it(`merge-conflict markers in the journal, the record lost, from ${first}: the conflict is named; resolved, it finishes`, SPAWNS, async () => {
      await stoppedTwoSteps();
      rmSync(pendingRecordPath(f.env));
      conflicted();
      const t = await follow(first);
      expect(t.messages.join('\n'), transcript(t)).toContain(`${JOURNAL_PATH} holds git merge-conflict markers`);
      await finished(t, 4);
      rolledBack();
    });
  }
  it('the journal a link to a copy of itself, the record lost: restored as told, it finishes; the link\'s target never written', SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const copy = path.join(f.home, 'journal-copy.json');
    renameSync(at(JOURNAL_PATH), copy);
    symlinkSync(copy, at(JOURNAL_PATH));
    const t = await follow();
    await finished(t, 4);
    rolledBack(); // the link replaced by the file it pointed to, the rollback finishes from it
    expect(t.messages.join('\n'), transcript(t)).toContain(`${JOURNAL_PATH} is a link to `);
    expect(readFileSync(copy, 'utf8')).toContain(plan.digest); // the link's target is never written
  });
});

// Finding 1 (this user's half): `.izzy-ds` this user's own but not writable. --adopt checks it before the lock and names the
// chmod; never a raw EACCES with this run's record already written as `listed`.
describe.skipIf(!posix)('finding 1: --adopt with a .izzy-ds this user owns but cannot write', () => {
  for (const shape of ['the listing (transaction.json deleted)', 'the takeover (transaction.json there)'] as const) {
    it(`${shape}: the chmod is named before anything is written; followed, it finishes`, SPAWNS, async () => {
      const plan = await stoppedTwoSteps();
      rmSync(pendingRecordPath(f.env));
      if (shape.startsWith('the listing')) rmSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')));
      chmodSync(at('.izzy-ds'), 0o555);
      reopen.push(() => chmodSync(at('.izzy-ds'), 0o755));
      const said = await outcome(adoptPending(f.root, f.env));
      expect(message(said)).toContain(`(chmod u+rwx ${realpathSync.native(at('.izzy-ds'))})`);
      expect(existsSync(pendingRecordPath(f.env))).toBe(false); // nothing written: no record, listed or not
      const t = await follow();
      await finished(t, 4);
      if (shape.startsWith('the takeover')) rolledBack();
      else expect([read('docs/x.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'x\n']);
    });
  }
});

// Finding 4 (3): this user's own recorded folder that can't be entered: the refusal names the chmod, and no --adopt that row
// 9 refuses with the same chmod.
describe.skipIf(!posix)("finding 4: the own-uid unreadable refusal offers no --adopt that can't finish", () => {
  it('the per-user folder chmod 000: the chmod, then --rollback; no dead --adopt clause; followed, it finishes', SPAWNS, async () => {
    await stoppedTwoSteps();
    const dir = userStateDir(f.env);
    chmodSync(dir, 0o000);
    reopen.push(() => chmodSync(dir, 0o700));
    const t = await follow('izzy-ds apply --rollback', { ...f.env, XDG_CONFIG_HOME: path.join(f.home, 'other') });
    expect(t.hops[0]!.out, transcript(t)).toContain('chmod u+rwx');
    expect(t.hops[0]!.out, transcript(t)).not.toContain('--adopt');
    expect(t.end, transcript(t)).toBe('finished');
    rolledBack();
  });
});

// Finding 3 (this user's half): an owner.json in a staging folder stagingUnsafe flags (`.izzy-ds/staging` writable by any uid,
// not sticky) is never trusted: the folder is unclaimed, never blocks, and --adopt lists it once.
describe.skipIf(!posix)('finding 3: an owner.json in a folder others could have written claims nothing', () => {
  it('staging 0777, not sticky, the record and journal lost: never blocks; --adopt lists and keeps it; no run is sent back', SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    chmodSync(at('.izzy-ds/staging'), 0o777);
    await assertMayPlan(f.root, f.env); // never blocks
    const t = await follow();
    expect(t.hops[0]!.out, transcript(t)).toContain(`${stagingDir(plan.digest)} holds copies from an apply that no record of this user's claims`);
    await finished(t, 2);
    expect([read('docs/x.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'x\n']);
  });
});
const outcome = (p: Promise<unknown>) => p.then((r) => r, (e: Error) => e);
const message = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);

// Finding 1, the guard behind it: a record this run wrote as `listed` for another uid's transaction never makes that
// transaction this run's (a listing that stopped before it ended the journal's pending); its refusal stays the other uid's.
describe.skipIf(!posix)("finding 1: this user's `listed` record of another uid's transaction claims nothing", () => {
  it("the journal's pending another uid's (4242), this user's record of it marked listed: --rollback is refused as 4242's, nothing written", async () => {
    const plan = await stoppedTwoSteps();
    const journal = await loadJournal(f.root);
    await saveJournal(f.root, { ...journal, pending: { ...journal.pending!, uid: 4242, gid: 4242, stateDir: path.join(f.home, 'gone-4242', 'izzy-ds'), stateId: undefined } });
    const file = pendingRecordPath(f.env);
    const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, Record<string, unknown>> };
    for (const k of Object.keys(all.transactions)) all.transactions[k] = { ...all.transactions[k], listed: 'the copies, listed' };
    writeFileSync(file, JSON.stringify(all, null, 2));
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toContain(`(${plan.digest}) that uid 4242 began`);
    expect([(await loadJournal(f.root)).pending?.id, read('docs/x.md')]).toEqual([plan.digest, 'x2\n']);
  });
});

// PR #21 review (round 18's open point): a `.izzy-ds/staging/<hex>` folder no record of this user's claims is never in a
// chown target, which would make another uid's copies in it this user's, so adoptable (rule 1(b)). No test here can chown,
// so assertOwnState's `uid` stands in for a user who isn't the files' owner: everything the test makes reads as another
// uid's, the planted folder's too (test inputs: the folder, its transaction.json and plan.diff).
describe.skipIf(!posix)("PR #21 review: a staging folder no record of this user's claims is never in a chown", () => {
  it('names the planted folder on its own with no chown, and chowns the folders that hold it alone (no -R)', async () => {
    const owner = process.getuid!();
    const me = owner + 1; // test input: the user running izzy-ds
    const hex = 'c'.repeat(64);
    mkdirSync(at(`.izzy-ds/staging/${hex}/.izzy-ds`), { recursive: true });
    writeFileSync(at(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`), '{}\n');
    writeFileSync(at('.izzy-ds/plan.diff'), 'a diff (test input)\n');
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    const staging = path.join(state, 'staging');
    const planted = path.join(staging, hex);
    const err = await assertOwnState(f.root, f.env, me).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    const message = (err as Error).message;
    // PR #21 Opus review, finding 3: this user's record was read and doesn't claim it
    expect(message.startsWith(`${staging} holds a folder another uid owns that no record of yours claims (${planted}: uid ${owner}); izzy-ds leaves it out of the chown below and never takes it over. `), message).toBe(true);
    const chown = /\((sudo chown [^)]*)\)/.exec(message)?.[1] ?? '';
    expect(chown.startsWith(`sudo chown ${me} ${state} ${staging} && sudo chown -R ${me} `)).toBe(true);
    expect(chown).toContain(path.join(state, 'plan.diff'));
    expect(chown).not.toContain(hex); // what the planted folder holds stays as it is
    expect(message).toMatch(/, then run the command again$/);
  });

  // PR #21 Opus review, finding 3: with the per-user folder another uid's, the record can't be read, so the folder is never
  // called unclaimed: it may be the developer's own transaction (row 2), holding the only copies from before an apply
  it("with this user's record unreadable, says the folder can't yet be matched to a record, must be kept, and is left out of the chown", async () => {
    const owner = process.getuid!();
    const me = owner + 1; // test input: the user running izzy-ds
    const hex = 'c'.repeat(64);
    mkdirSync(at(`.izzy-ds/staging/${hex}/.izzy-ds`), { recursive: true });
    writeFileSync(at(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`), '{}\n');
    const dir = userStateDir(f.env);
    mkdirSync(dir, { recursive: true }); // the owner's, so not the user's: its record can't be read
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    const staging = path.join(state, 'staging');
    const planted = path.join(staging, hex);
    const message = ((await assertOwnState(f.root, f.env, me).catch((e: unknown) => e)) as Error).message;
    expect(message.startsWith(
      `${staging} holds a folder another uid owns (${planted}: uid ${owner}) that izzy-ds can't yet match to a record of yours, because ${dir} isn't yours; ` +
        `keep it: it may hold the only copies of your files from before an apply. It is left out of the chown below; ` +
        `once that is done, run the command again and izzy-ds will tell whether your record claims it. `,
    ), message).toBe(true);
    expect(message).not.toContain('no record of yours claims');
    expect(/\((sudo chown [^)]*)\)/.exec(message)?.[1] ?? '').not.toContain(hex);
  });

  // PR #21 Opus review, finding 2: a staging folder another uid owns that this run can't list (mode 000 here; another uid's
  // 0700 in the container) may hold a planted folder, so it is never in a chown -R: it is named alone, and once it can be
  // listed the next run applies the planted/claimed split
  it("names another uid's staging it can't list alone, never in a chown -R; listable, the planted folder in it is left out", async () => {
    const owner = process.getuid!();
    const me = owner + 1; // test input: the user running izzy-ds
    const hex = 'c'.repeat(64);
    mkdirSync(at(`.izzy-ds/staging/${hex}/.izzy-ds`), { recursive: true });
    writeFileSync(at(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`), '{}\n'); // test input: a forged transaction
    writeFileSync(at('.izzy-ds/plan.diff'), 'a diff (test input)\n');
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    const staging = path.join(state, 'staging');
    chmodSync(staging, 0o000);
    reopen.push(() => chmodSync(staging, 0o755));
    const message = ((await assertOwnState(f.root, f.env, me).catch((e: unknown) => e)) as Error).message;
    expect(message.startsWith(`${staging} belongs to uid ${owner} and izzy-ds can't list it yet, so it can't tell which folders in it are yours; the chown below takes that folder alone, never what it holds. `), message).toBe(true);
    const chown = /\((sudo chown [^)]*)\)/.exec(message)?.[1] ?? '';
    expect(chown.startsWith(`sudo chown ${me} ${state} ${staging} && sudo chown -R ${me} `), chown).toBe(true);
    expect(chown.split(' && ')[1]).not.toContain(staging);
    expect(chown).toContain(path.join(state, 'plan.diff'));

    chmodSync(staging, 0o755); // as the plain chown leaves it: listable
    const next = ((await assertOwnState(f.root, f.env, me).catch((e: unknown) => e)) as Error).message;
    expect(next).toContain(`(${path.join(staging, hex)}: uid ${owner})`);
    expect(/\((sudo chown [^)]*)\)/.exec(next)?.[1] ?? '').not.toContain(hex);
  });

  // Codex re-check R1-6: `.izzy-ds` is never a chown -R target, since it may hold another run's checkout claim by the time the
  // chown runs: it is named alone, and what it holds by its entries
  it('with no staging folder holding what another uid owns: .izzy-ds alone, then its entries -R', async () => {
    mkdirSync(at('.izzy-ds'), { recursive: true });
    writeFileSync(at('.izzy-ds/plan.diff'), 'a diff (test input)\n');
    const me = process.getuid!() + 1; // test input: the user running izzy-ds
    const err = await assertOwnState(f.root, f.env, me).catch((e: unknown) => e);
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    expect((err as Error).message).toContain(`(sudo chown ${me} ${state} && sudo chown -R ${me} ${path.join(state, 'plan.diff')})`);
    expect((err as Error).message).not.toContain('no record of yours claims');
  });
});
