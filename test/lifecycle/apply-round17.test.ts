import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { adoptPending, applyPlan, applyStepAt, assertMayPlan, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { followWays, locksOfStoppedRun, transcript, type Followed } from './helpers/follow.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

// Task 3, round 17 (task-3-round17.md), the round-16 re-review's findings (r16-review/findings.md in the ledger): rows 1 to 10,
// and the invariant behind rows 1 and 2, every way out izzy-ds prints is one that can finish, for the user who reads it. The
// ways out are followed with helpers/follow.ts, exactly as printed, through `sh -c` and the CLI's `izzy-ds apply`. Every repo,
// folder, plan, record and file below is a test input. Other uids, root, sudo and ext4 are in apply-sudo.test.ts, as root.
// Round 18: only a test that spawns the CLI (once per hop; the container's ext4 under a parallel run takes 5 s for one) gets
// 180 s (SPAWNS); every in-process test keeps vitest's 5 s, so a near-hang in --adopt or the lock code still fails. The
// hooks make and drop a fixture (a git repo), with 60 s.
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
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const outcome = (p: Promise<unknown>) => p.then((r) => r, (e: Error) => e);
const message = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const sorted = (r: unknown) => [...(r as string[])].sort();
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const otherEnv = () => ({ XDG_CONFIG_HOME: path.join(f.home, 'other') });
const KEEPS = 'izzy-ds keeps this folder, never deletes it, and no longer counts it as pending';
const copyLine = (plan: Plan, p: string) => `${backupPath(plan.digest, p)} is ${p}'s version from before the apply`;

async function stoppedTwoSteps(env: NodeJS.ProcessEnv = f.env): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned({ ...f, env }, draft('init', [editX, createA]));
  await beginTransaction(f.root, plan, env);
  for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts({ ...f, env }, plan));
  return plan;
}
// The ways out, followed from `first` as this test's user, with a fresh folder of its own where one is asked for.
const follow = (first = 'izzy-ds apply --rollback', env: NodeJS.ProcessEnv = f.env): Promise<Followed> =>
  followWays(f.root, first, { env, fresh: () => tempDir('izzy-ds-fresh-', f.home) });
const runs = (t: Followed) => t.hops.filter((h) => /izzy-ds apply/.test(h.cmd)).length;
const last = (t: Followed) => t.hops[t.hops.length - 1]!.out;
// Nothing is pending: the journal's `pending` ended, --rollback finds nothing, planning isn't refused.
async function nothingPending(): Promise<void> {
  expect((await loadJournal(f.root)).pending).toBeNull();
  expect(await rollbackPending(f.root, f.env)).toEqual([]);
  await assertMayPlan(f.root, f.env);
}
const finished = (t: Followed, hops: number) => {
  expect(t.end, transcript(t)).toBe('finished');
  expect(runs(t), transcript(t)).toBeLessThanOrEqual(hops);
};

describe.skipIf(!posix)("row 1 (L, shape a): --adopt with no copy of the steps it can trust lists the copies, keeps the folder and ends the journal's pending", () => {
  for (const variant of ['L1: transaction.json deleted', 'L3: transaction.json edited to another digest'] as const) {
    it(`${variant}: finishes in 2 hops, nothing in the repo changes, the copies stay`, SPAWNS, async () => {
      const plan = await stoppedTwoSteps();
      rmSync(pendingRecordPath(f.env)); // the record lost
      const steps = at(backupPath(plan.digest, '.izzy-ds/transaction.json'));
      if (variant.startsWith('L1')) rmSync(steps);
      else writeFileSync(steps, readFileSync(steps, 'utf8').replace(plan.digest, `sha256:${'e'.repeat(64)}`));
      const t = await follow();
      finished(t, 2);
      expect(last(t)).toBe(`izzy-ds apply: ${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) but no record of its steps, so izzy-ds can't tell these files from team edits, and restored nothing: ${copyLine(plan, 'docs/x.md')}; ${KEEPS}`);
      expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
      expect(read(backupPath(plan.digest, '.izzy-ds/kept.txt'))).toBe(`${last(t).replace(/^izzy-ds apply: /, '')}\n`);
      await nothingPending();
      expect(existsSync(at(backupPath(plan.digest, 'docs/x.md')))).toBe(true); // never swept
    });
  }

  for (const variant of ['L4: the staging folder gone (the journal travelled without it)', "L4b: and the recorded per-user folder gone too, as on another clone"] as const) {
    it(`${variant}: nothing is made again; the copies are said to be gone, the paths named, and pending ended`, SPAWNS, async () => {
      const plan = await stoppedTwoSteps();
      if (variant.startsWith('L4b')) rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
      else rmSync(pendingRecordPath(f.env));
      rmSync(at(stagingDir(plan.digest)), { recursive: true }); // .izzy-ds/staging/ is in the kit's .gitignore block; journal.json isn't
      const t = await follow();
      finished(t, 2);
      if (variant.startsWith('L4b')) expect(t.hops[0]!.out).toContain(", which isn't here;");
      expect(last(t)).toBe(
        `izzy-ds apply: the copies izzy-ds made before the apply (${plan.digest}) are gone (${stagingDir(plan.digest)} isn't here), so izzy-ds can't tell these ` +
          'files from team edits, and restored nothing: docs/new/a.md, docs/x.md; izzy-ds no longer counts it as pending',
      );
      expect(existsSync(at(stagingDir(plan.digest)))).toBe(false);
      expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']);
      await nothingPending();
    });
  }

  it('L2: a journal that records no starter, its record lost and transaction.json gone: the same, in 2 hops', SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const j = await loadJournal(f.root);
    const { uid: _u, user: _n, gid: _g, stateDir: _d, stateId: _i, ...older } = j.pending!;
    await saveJournal(f.root, { ...j, pending: older });
    rmSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')));
    const t = await follow();
    finished(t, 2);
    expect(t.hops[0]!.out).toContain("that wasn't started on this machine");
    expect(last(t)).toContain(`but no record of its steps, so izzy-ds can't tell these files from team edits, and restored nothing: ${copyLine(plan, 'docs/x.md')}; ${KEEPS}`);
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']);
    await nothingPending();
  });

  it("the listing goes to this run's record before the journal's pending ends: stopped there, --rollback says it again and finishes", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')));
    const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
    const journalTemp = tempNameFor(plan.digest, 'file', JOURNAL_PATH);
    const r = await stopAt(scope, { n: 1, after: false }, () => adoptPending(f.root, f.env), (op, a) => op === 'open' && (a[0] ?? '').endsWith(`${path.sep}${journalTemp}`));
    expect(r.stopped).toBe(true);
    locksOfStoppedRun(userStateDir(f.env), f.root);
    expect((await loadJournal(f.root)).pending?.id).toBe(plan.digest);
    const record = JSON.parse(readFileSync(pendingRecordPath(f.env), 'utf8')) as { transactions: Record<string, { listed?: string }> };
    const listed = Object.values(record.transactions)[0]!.listed!;
    expect(listed).toContain('but no record of its steps');
    expect(message(await outcome(assertMayPlan(f.root, f.env)))).toBe(`an interrupted apply (${plan.digest}) is pending; run ${cliAt(f.root)} apply --rollback`);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(`the rollback of the apply ${plan.digest} stopped before it finished; run ${cliAt(f.root)} apply --rollback`);
    expect(message(await outcome(rollbackPending(f.root, f.env)))).toBe(listed);
    await nothingPending();
    expect([read('docs/x.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'x\n']);
  });
});

describe.skipIf(!posix)("row 2 (E1/V3a): this user's record of another transaction the journal doesn't name is displaced, kept and listed", () => {
  it("E1: the record's id edited to another digest: finishes through the follow helper; the journal's transaction is rolled back", SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    const file = pendingRecordPath(f.env);
    const other = `sha256:${'d'.repeat(64)}`;
    writeFileSync(file, readFileSync(file, 'utf8').split(plan.digest).join(other), { mode: 0o600 });
    // issue #234: this user's own is finished first (here a record with no staging folder: nothing to do), and the journal's
    // transaction left byte for byte; then a second command, the way out the first one names, takes it over
    const journal = read(JOURNAL_PATH);
    const one = await followWays(f.root, 'izzy-ds apply --rollback', { env: f.env, max: 1 });
    expect(one.hops, transcript(one)).toHaveLength(1);
    expect([read(JOURNAL_PATH), existsSync(file) && readFileSync(file, 'utf8').includes(other)], transcript(one)).toEqual([journal, false]);
    expect(last(one)).not.toContain('restored 2 files');
    const way = /run (\S.* apply --rollback --adopt)/.exec(last(one))?.[1];
    expect(way, transcript(one)).toBeDefined();
    const t = await follow(way);
    expect(t.end, transcript(t)).toBe('finished');
    expect(t.hops, transcript(t)).toHaveLength(1);
    expect(last(t)).toContain('izzy-ds apply --rollback: restored 2 files');
    expect(last(t)).not.toContain('izzy-ds kept');
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', null]);
    await nothingPending();
  });

  it("the record holds another transaction and the journal names none (a begin stopped before its journal save): the --rollback that finishes it names the one still pending", SPAWNS, async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, createA]));
    const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
    const journalTemp = tempNameFor(plan.digest, 'file', JOURNAL_PATH);
    expect((await stopAt(scope, { n: 1, after: false }, () => beginTransaction(f.root, plan, f.env), (op, a) => op === 'open' && (a[0] ?? '').endsWith(`${path.sep}${journalTemp}`))).stopped).toBe(true);
    locksOfStoppedRun(userStateDir(f.env), f.root);
    const file = pendingRecordPath(f.env);
    writeFileSync(file, readFileSync(file, 'utf8').split(plan.digest).join(`sha256:${'d'.repeat(64)}`), { mode: 0o600 });
    const t = await follow();
    finished(t, 2);
    expect(t.hops[0]!.out).toContain(`izzy-ds apply: ${stagingDir(plan.digest)} holds an apply in progress (${plan.digest}) that uid ${process.getuid!()} began`);
    expect(t.hops[0]!.out).toContain('izzy-ds apply --rollback: restored 0 files');
    expect(last(t)).toContain(KEEPS);
    await nothingPending();
  });

  it("V3: D's staging folder, there with its copy, is kept (never deleted, never swept) and listed", SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    const dhex = 'd'.repeat(64);
    const other = `sha256:${dhex}`;
    mkdirSync(at(`.izzy-ds/staging/${dhex}/docs`), { recursive: true });
    writeFileSync(at(`.izzy-ds/staging/${dhex}/docs/y.md`), "D's copy\n");
    const file = pendingRecordPath(f.env);
    writeFileSync(file, readFileSync(file, 'utf8').split(plan.digest).join(other), { mode: 0o600 });
    // issue #234: this user's own (D's record) is ended first, and the journal's transaction left to a second command
    const journal = read('.izzy-ds/journal.json');
    const one = await followWays(f.root, 'izzy-ds apply --rollback --adopt', { env: f.env, max: 1 });
    expect(one.hops, transcript(one)).toHaveLength(1);
    const way = `${cliAt(f.root)} apply --rollback --adopt`;
    // review 2, finding 9: the whole message: D's folder named (it isn't the one D's record made), the journal's transaction
    // still pending with its way out, and what was kept
    expect(last(one)).toBe(
      [
        `izzy-ds apply: ${stagingDir(other)} holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) has it pending, run ${way}`,
        `izzy-ds apply: ${JOURNAL_PATH} records an apply in progress (${plan.digest}) that uid ${process.getuid!()} began, with its record in ${realpathSync.native(path.dirname(file))}, which no longer holds it; ` +
          'izzy-ds finishes a transaction only as the uid that began it, from that record, so nothing was changed: if izzy-ds ran in a container or on another machine, finish it there; ' +
          `if that run, container or machine is gone for good, run ${way}`,
        "izzy-ds apply: the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/new/a.md: izzy-ds can't tell whether the apply wrote it or someone else did (the checkpoint of the " +
          'steps it began is gone with its staging folder, or another uid could have written it); izzy-ds left it as it is. ' +
          "docs/x.md: the staging folder isn't the one this apply made for its copies, so izzy-ds read nothing from it; izzy-ds left it as it is. " +
          `${JOURNAL_PATH}: it changed since the apply began, by something else (a merge or a checkout, for example); izzy-ds kept it, and took out only this apply's own pending mark, if it was there.`,
      ].join('\n'),
    );
    expect([read('.izzy-ds/journal.json'), read(`.izzy-ds/staging/${dhex}/docs/y.md`), existsSync(file) && readFileSync(file, 'utf8').includes(other)]).toEqual([journal, "D's copy\n", false]);
    const t = await follow(/in progress .* run (\S.* apply --rollback --adopt)$/m.exec(last(one))![1]); // as printed for the journal's
    expect(t.end, transcript(t)).toBe('finished');
    expect(t.hops, transcript(t)).toHaveLength(2); // the journal's is rolled back; the same command again lists D's folder, and keeps it
    expect(t.hops[0]!.out).toContain('izzy-ds apply --rollback: restored 2 files');
    expect(last(t)).toContain(KEEPS);
    expect([read('docs/x.md'), read('docs/new/a.md'), read(`.izzy-ds/staging/${dhex}/docs/y.md`)]).toEqual(['x\n', null, "D's copy\n"]);
    // a later apply, and its sweep, leave it
    const later = await planned(f, draft('init', [{ kind: 'create', path: 'docs/z.md', contents: 'z\n', owner: 'project' }], { phase: 'z' }));
    expect(await applyPlan(f.root, applyOpts(f, later))).toMatchObject({ status: 'applied' });
    expect(read(`.izzy-ds/staging/${dhex}/docs/y.md`)).toBe("D's copy\n");
  });
});

describe.skipIf(!posix)("row 4 (RS-B): transaction.json records every result the record does, written first", () => {
  const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
  // editX, a run step that rewrites docs/x.md (the apply's own change), then create docs/y.md, stopped before docs/y.md
  async function stoppedAfterRun(stopOf: (plan: Plan) => (op: string, a: readonly string[]) => boolean, after = false): Promise<Plan> {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, install, { kind: 'create', path: 'docs/y.md', contents: 'y\n', owner: 'project' }], { packageManager: 'npm' }));
    const stop = stopOf(plan);
    const runner = fakeRunner(() => {
      writeFileSync(at('docs/x.md'), 'x2\nnpm reformatted\n'); // the apply's own run step rewrites a journaled file
      return 0;
    }).runner;
    const r = await stopAt(scope(), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, plan, { runner })), stop);
    expect(r.stopped).toBe(true);
    locksOfStoppedRun(userStateDir(f.env), f.root); // as a killed run leaves them, for the CLI runs that follow
    expect(read('docs/x.md')).toBe('x2\nnpm reformatted\n');
    return plan;
  }
  const beforeY = (plan: Plan) => (op: string, a: readonly string[]) => op === 'open' && (a[0] ?? '').endsWith(`${path.sep}docs${path.sep}${tempNameFor(plan.digest, 'file', 'docs/y.md')}`);
  // Codex re-check 3 (S1-6): a run step's states are listed under its step index (byStep), beside `results`
  type Steps = { results: Record<string, string[]>; byStep?: Record<string, [number, string | null][]> };
  const statesOf = (t: Steps, p: string) => [...(t.results[p] ?? []), ...(t.byStep?.[p] ?? []).map(([, d]) => d)];
  const stepsOf = (plan: Plan) => JSON.parse(read(backupPath(plan.digest, '.izzy-ds/transaction.json'))!) as Steps;
  const recordOf = () => Object.values((JSON.parse(readFileSync(pendingRecordPath(f.env), 'utf8')) as { transactions: Record<string, Steps> }).transactions)[0]! as Steps;

  for (const lose of ['the record deleted', 'the per-user folder gone (another machine, or a container gone)'] as const) {
    it(`RS-B (${lose}): --adopt reverts docs/x.md to x, as --rollback does with the record`, SPAWNS, async () => {
      const plan = await stoppedAfterRun(beforeY);
      expect([stepsOf(plan).results, stepsOf(plan).byStep]).toEqual([recordOf().results, recordOf().byStep]); // the same results, in the same order
      expect(statesOf(stepsOf(plan), "docs/x.md")).toContain(sha256("x2\nnpm reformatted\n"));
      if (lose.startsWith('the record')) rmSync(pendingRecordPath(f.env));
      else rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
      const t = await follow();
      finished(t, 2);
      expect([read('docs/x.md'), read('docs/y.md')], transcript(t)).toEqual(['x\n', null]);
      await nothingPending();
    });
  }

  it("RS-A control: with the record, --rollback reverts docs/x.md", async () => {
    const plan = await stoppedAfterRun(beforeY);
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(read('docs/x.md')).toBe('x\n');
  });

  for (const reader of ['--adopt, the record removed', "the owner's --rollback, from its record"] as const) {
    it(`stopped between the two writes (transaction.json written, the record not yet): ${reader} reverts the run step's change`, async () => {
      // the record's write is its temp file in the lock folder, renamed into place: stop before that temp is opened, once
      // staging's copy of the steps holds the run step's state
      let stepsWritten = false;
      const plan = await stoppedAfterRun((p0) => (op, a) => {
        const p = a[0] ?? '';
        if (op === 'rename' && p.endsWith(`${path.sep}${tempNameFor(p0.digest, 'file', backupPath(p0.digest, '.izzy-ds/transaction.json'))}`) && read('docs/x.md') === 'x2\nnpm reformatted\n') {
          stepsWritten = true;
          return false;
        }
        return stepsWritten && op === 'open' && p.includes('pending.json');
      });
      const state = sha256('x2\nnpm reformatted\n');
      expect(statesOf(stepsOf(plan), "docs/x.md")).toContain(state);
      expect(statesOf(recordOf(), "docs/x.md")).not.toContain(state);
      if (reader.startsWith('--adopt')) {
        rmSync(pendingRecordPath(f.env));
        expect(sorted(await adoptPending(f.root, f.env))).toEqual(['docs/x.md']);
      } else expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
      expect(read('docs/x.md')).toBe('x\n');
    });
  }
});

describe.skipIf(!posix)('row 5 (F): --adopt takes over only a transaction.json tied to the journal, acts only on what it lists, never from a folder others could write', () => {
  const hex = 'c'.repeat(64);
  const id = `sha256:${hex}`;
  function plant(t: Record<string, unknown>, files: Record<string, string> = {}): void {
    mkdirSync(at(`.izzy-ds/staging/${hex}/.izzy-ds`), { recursive: true });
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(path.dirname(at(`.izzy-ds/staging/${hex}/${p}`)), { recursive: true });
      writeFileSync(at(`.izzy-ds/staging/${hex}/${p}`), c);
    }
    writeFileSync(
      at(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`),
      JSON.stringify({ version: 1, id, startedAt: '2026-11-05T00:00:00.000Z', backups: {}, base: {}, manifest: null, folders: [], kit: [], journal: null, results: {}, modes: {}, ...t }, null, 2),
    );
  }
  // a repo an earlier apply wrote a manifest in, with a team file and the team's empty folder
  async function teamRepo(): Promise<void> {
    await writeRepoFile(f.root, 'docs/team.md', 'the team file\n');
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/kit.md', contents: 'k\n', owner: 'kit' }]));
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    mkdirSync(at('docs/empty'));
  }
  const intact = () => {
    expect([read('docs/team.md'), existsSync(at('.izzy-ds/manifest.json')), existsSync(at('docs/empty'))]).toEqual(['the team file\n', true, true]);
  };
  const cases: [string, () => void][] = [
    ['F1: backups {docs/team.md: null}, results {}', () => plant({ backups: { 'docs/team.md': null }, base: { 'docs/team.md': null } })],
    ["F1b: results naming the team file's own digest", () => plant({ backups: { 'docs/team.md': null }, base: { 'docs/team.md': null }, results: { 'docs/team.md': [null, sha256('the team file\n')] } })],
    [
      'F2: a forged copy at mode 0777',
      () => plant({ backups: { 'docs/team.md': `.izzy-ds/staging/${hex}/docs/team.md` }, base: { 'docs/team.md': sha256('FORGED\n') }, modes: { 'docs/team.md': 0o777 } }, { 'docs/team.md': 'FORGED\n' }),
    ],
    ['F5: folders [docs/empty]', () => plant({ folders: ['docs/empty'] })],
    ['F6: manifest null, no manifest entry in results', () => plant({})],
    ['control: paths out of the repo and state paths', () => plant({ backups: { '../escape': null, '.git/hooks/x': null, '.izzy-ds/journal.json': null }, base: { '../escape': null, '.git/hooks/x': null, '.izzy-ds/journal.json': null } })],
  ];
  for (const [name, setup] of cases) {
    it(`${name}: untied to any pending, so it is listed and kept, and nothing of the team's is touched`, SPAWNS, async () => {
      await teamRepo();
      setup();
      const t = await follow();
      finished(t, 2);
      expect(t.hops[0]!.out).toContain(`${stagingDir(id)} holds copies from an apply that no record of this user's claims; if no izzy-ds run`);
      expect(last(t)).toContain(`izzy-ds apply: ${stagingDir(id)} holds copies from an apply (${id}) that no record of this user's claims and the journal doesn't record as pending, so izzy-ds can't tie them to the run that made them, and restored nothing: `);
      intact();
      expect(read('docs/team.md')).toBe('the team file\n');
      await nothingPending();
    });
  }

  it("a transaction.json tied to the journal, but with no state listed for a path or the manifest: those are kept and listed, the rest rolled back", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const file = at(backupPath(plan.digest, '.izzy-ds/transaction.json'));
    const t = JSON.parse(readFileSync(file, 'utf8')) as { results: Record<string, unknown> };
    delete t.results['docs/x.md'];
    writeFileSync(file, JSON.stringify(t, null, 2));
    const said = message(await outcome(adoptPending(f.root, f.env)));
    expect(said).toBe(
      `the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/x.md: staging's copy of the steps lists no state the apply left it in; izzy-ds left it as ` +
        `it is. The version from before the apply is ${backupPath(plan.digest, 'docs/x.md')}. Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', null]);
  });

  for (const [what, open] of [
    ['transaction.json writable by any uid', (plan: Plan) => chmodSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')), 0o666)],
    ['its staging folder writable by its group', (plan: Plan) => chmodSync(at(stagingDir(plan.digest)), 0o775)],
    ['.izzy-ds/staging writable by any uid and not sticky', () => chmodSync(at('.izzy-ds/staging'), 0o777)],
  ] as const) {
    it(`${what}: listed, never taken over, and no chown named; the journal's pending is ended`, SPAWNS, async () => {
      const plan = await stoppedTwoSteps();
      rmSync(pendingRecordPath(f.env));
      open(plan);
      const t = await follow();
      finished(t, 2);
      expect(last(t)).toContain(`${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) in a folder another uid could have written (`);
      expect(t.messages.join('\n')).not.toContain('chown');
      expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']);
      await nothingPending();
    });
  }

  it("a folder no record claims that this run can't mark kept (its .izzy-ds a file): named once, with no way out, never taken over", SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    rmSync(at(backupPath(plan.digest, '.izzy-ds')), { recursive: true });
    writeFileSync(at(backupPath(plan.digest, '.izzy-ds')), 'not a folder\n');
    const t = await follow();
    finished(t, 1);
    expect(last(t)).toBe(
      `izzy-ds apply: ${stagingDir(plan.digest)} holds copies from an apply that no record of this user's claims, in a folder this user can't mark kept; izzy-ds ` +
        'never takes it over or deletes it\nizzy-ds apply --rollback: restored 0 files',
    );
    expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
  });

  it("Q1, now: the record gone and the journal lost: --adopt lists the copies and keeps the folder (no pending ties it to a run)", SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    const t = await follow();
    finished(t, 2);
    expect(last(t)).toBe(
      `izzy-ds apply: ${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) that the journal doesn't record as pending, so izzy-ds can't tie them to the ` +
        `run that made them, and restored nothing: ${copyLine(plan, 'docs/x.md')}; ${KEEPS}`,
    );
    expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
    await nothingPending();
  });
});

describe.skipIf(!posix)('row 6 (RC2): a second --adopt whose gate passed before the first finished', () => {
  it('says the other run finished it, and writes nothing: no staging folder made again, no kept.txt', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    const fsp = (await import('node:fs')).promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const { syncBuiltinESMExports } = await import('node:module');
    const real = fsp.mkdir!;
    let first: string | null = null;
    let armed = true;
    fsp.mkdir = async (...args: unknown[]) => {
      if (armed && String(args[0]).startsWith(lock)) {
        armed = false;
        first = message(await outcome(adoptPending(f.root, f.env))); // run B, the other terminal, runs to the end first
      }
      return real(...args);
    };
    syncBuiltinESMExports();
    const notes: string[] = [];
    let second: string;
    try {
      second = message(await outcome(adoptPending(f.root, f.env, { note: (n) => notes.push(n) })));
    } finally {
      fsp.mkdir = real;
      syncBuiltinESMExports();
    }
    expect(first).toBe('finished ["docs/new/a.md","docs/x.md"]');
    expect(second).toBe('finished []');
    expect(notes).toEqual([`another izzy-ds run finished the apply ${plan.digest} meanwhile; nothing was changed`]);
    expect([existsSync(at(stagingDir(plan.digest))), existsSync(at('.izzy-ds/staging'))]).toEqual([false, false]);
  });
});

describe.skipIf(!posix)('row 7 (K2): a folder --adopt listed and kept, then the same plan applied again', () => {
  it('names what happened, and invites deletion only once the copies are no longer needed', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, createA]));
    await beginTransaction(f.root, plan, f.env); // stopped right after begin: no step ran
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    rmSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')));
    expect(message(await outcome(adoptPending(f.root, f.env)))).toContain(KEEPS);
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(
      `${stagingDir(plan.digest)} holds the copies from before an earlier apply of this plan that izzy-ds couldn't roll back, so it listed them and kept the folder ` +
        '(kept.txt says why); delete it once you no longer need them, then apply again',
    );
  });
});

describe.skipIf(!posix)("row 8 (E2/V3b): the journal's backups edited: row 1's case, and no 'by hand' anywhere", () => {
  for (const first of ['izzy-ds apply --rollback', 'izzy-ds apply --rollback --adopt'] as const) {
    it(`followed from ${first}: each copy listed with its path, the folder kept, pending ended`, SPAWNS, async () => {
      const plan = await stoppedTwoSteps();
      const j = await loadJournal(f.root);
      await saveJournal(f.root, { ...j, pending: { ...j.pending!, backups: { ...j.pending!.backups, 'docs/x.md': null } } });
      const t = await follow(first);
      finished(t, 1);
      expect(last(t)).toBe(
        `izzy-ds apply: ${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) whose backups in the journal aren't the ones izzy-ds recorded when it ` +
          `began, so izzy-ds can't tell these files from team edits, and restored nothing: ${copyLine(plan, 'docs/x.md')}; ${KEEPS}`,
      );
      expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);
      await nothingPending();
    });
  }

  it("its record lost too: --adopt finds staging's copy of the steps not tied to the journal (other backups), so lists and keeps it", SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const j = await loadJournal(f.root);
    await saveJournal(f.root, { ...j, pending: { ...j.pending!, backups: { ...j.pending!.backups, 'docs/x.md': null } } });
    const t = await follow();
    finished(t, 2);
    expect(last(t)).toBe(
      `izzy-ds apply: ${stagingDir(plan.digest)} holds copies from an apply (${plan.digest}) whose record of its steps doesn't match the journal's, so izzy-ds can't ` +
        `tell these files from team edits, and restored nothing: ${copyLine(plan, 'docs/x.md')}; ${KEEPS}`,
    );
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']);
    await nothingPending();
  });

  it('the resume names --rollback, which then finishes', async () => {
    const plan = await stoppedTwoSteps();
    const j = await loadJournal(f.root);
    await saveJournal(f.root, { ...j, pending: { ...j.pending!, backups: { ...j.pending!.backups, 'docs/x.md': null } } });
    expect(message(await outcome(applyPlan(f.root, applyOpts(f, plan))))).toBe(
      `${JOURNAL_PATH}: the pending transaction's backups aren't the ones izzy-ds recorded when it began; run ${cliAt(f.root)} apply --rollback`,
    );
  });

  it("no message the apply engine can print says 'by hand' (every string in its sources, comments aside)", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const files = ['src/lifecycle/plan/apply.ts', 'src/lifecycle/plan/journal.ts', 'src/lifecycle/user-dir.ts', 'src/cli/commands/apply.ts'].map((p) => path.join(here, '../..', p));
    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .map((l) => l.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/ .*$/, ''))
        .join('\n');
      const strings = code.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];
      expect(strings.filter((s) => /by hand/.test(s)), file).toEqual([]);
    }
  });
});

describe.skipIf(!posix || process.getuid?.() === 0)("row 9 (V4): --adopt refuses when the recorded folder's lock can't be checked, or is live", () => {
  it("the record file unreadable, a live lock in that folder: --adopt from another folder refuses, naming the run", async () => {
    await stoppedTwoSteps();
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    mkdirSync(lock);
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.ppid, startedAt: '2026-11-13T09:00:00.000Z', host: hostname() }) + '\n');
    chmodSync(pendingRecordPath(f.env), 0o000);
    reopen.push(() => chmodSync(pendingRecordPath(f.env), 0o600));
    expect(message(await outcome(adoptPending(f.root, otherEnv())))).toMatch(/^another izzy-ds apply is running in this repo \(pid \d+, started 2026-11-13T09:00:00.000Z\); /);
    expect(read('docs/x.md')).toBe('x2\n');
    expect(existsSync(path.join(f.home, 'other'))).toBe(false);
  });

  it("the recorded folder can't be entered: --adopt from another folder refuses, naming the folder and the chmod; followed, it finishes", SPAWNS, async () => {
    const plan = await stoppedTwoSteps();
    const dir = userStateDir(f.env);
    chmodSync(dir, 0o000);
    reopen.push(() => chmodSync(dir, 0o700));
    const said = message(await outcome(adoptPending(f.root, otherEnv())));
    const real = path.join(realpathSync.native(path.dirname(dir)), 'izzy-ds');
    expect(said).toBe(
      `izzy-ds can't tell whether a run of uid ${process.getuid!()} holds this repo's apply lock in ${real}, which uid ${process.getuid!()} can't read, so it took ` +
        `nothing over and nothing was changed: make it readable again (chmod u+rwx ${real}), then run ${cliAt(f.root)} apply --rollback`,
    );
    expect(read('docs/x.md')).toBe('x2\n');
    const t = await follow('izzy-ds apply --rollback --adopt', otherEnv());
    expect(t.end, transcript(t)).toBe('finished');
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', null]);
    void plan;
  });
});

describe.skipIf(!posix)('row 10: the surviving mutants of the round-16 re-review, each now killed by a test', () => {
  it("V5: transaction.json whose base doesn't name every backed-up path is trusted for nothing", async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const file = at(backupPath(plan.digest, '.izzy-ds/transaction.json'));
    const t = JSON.parse(readFileSync(file, 'utf8')) as { base: Record<string, unknown> };
    delete t.base['docs/x.md'];
    writeFileSync(file, JSON.stringify(t, null, 2));
    expect(message(await outcome(adoptPending(f.root, f.env)))).toContain('but no record of its steps');
    expect(read('docs/x.md')).toBe('x2\n');
  });

  it('V6: a staging folder that is a link is never read for its steps, and nothing is taken over', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    const hex = plan.digest.slice('sha256:'.length);
    renameSync(at(stagingDir(plan.digest)), at(`.izzy-ds/real-${hex}`));
    symlinkSync(path.join('..', `real-${hex}`), at(stagingDir(plan.digest)));
    const said = message(await outcome(adoptPending(f.root, f.env)));
    expect(said).toContain('is a symlink');
    expect(read('docs/x.md')).toBe('x2\n');
    expect(existsSync(pendingRecordPath(f.env))).toBe(false);
    expect((await loadJournal(f.root)).pending?.id).toBe(plan.digest);
  });

  it('V12: a staging folder already listed and kept is not listed or taken over again', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    rmSync(at(backupPath(plan.digest, '.izzy-ds/owner.json'))); // a folder no record or owner.json claims
    expect(message(await outcome(adoptPending(f.root, f.env)))).toContain(KEEPS);
    expect(existsSync(at(backupPath(plan.digest, '.izzy-ds/kept.txt')))).toBe(true);
    const notes: string[] = [];
    expect(await adoptPending(f.root, f.env, { note: (n) => notes.push(n) })).toEqual([]);
    expect(notes).toEqual([]); // nothing to list, and no run finished anything meanwhile
  });

  it('V14: a round-15 identity (no birth time) still names the recorded folder: another run of this uid is sent to it', async () => {
    await stoppedTwoSteps();
    const j = await loadJournal(f.root);
    const [dev, ino] = j.pending!.stateId!.split(':');
    await saveJournal(f.root, { ...j, pending: { ...j.pending!, stateId: `${dev}:${ino}` } });
    const dir = path.join(realpathSync.native(path.dirname(userStateDir(f.env))), 'izzy-ds');
    expect(message(await outcome(rollbackPending(f.root, otherEnv())))).toContain(`run env XDG_CONFIG_HOME=${path.dirname(dir)} ${cliAt(f.root)} apply --rollback`);
  });

  it("V16: a round-12 journal (uid, no stateDir) whose transaction this run's record holds is this run's", async () => {
    await stoppedTwoSteps();
    const j = await loadJournal(f.root);
    const { stateDir: _d, stateId: _i, user: _n, gid: _g, ...older } = j.pending!;
    await saveJournal(f.root, { ...j, pending: older });
    expect(sorted(await rollbackPending(f.root, f.env))).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  it('every staging folder in a listing is named; none is taken over', async () => {
    const plan = await stoppedTwoSteps();
    rmSync(pendingRecordPath(f.env));
    rmSync(at(JOURNAL_PATH));
    rmSync(at(backupPath(plan.digest, '.izzy-ds/owner.json')));
    const second = 'e'.repeat(64);
    mkdirSync(at(`.izzy-ds/staging/${second}/docs`), { recursive: true });
    writeFileSync(at(`.izzy-ds/staging/${second}/docs/x.md`), 'old\n');
    const said = message(await outcome(adoptPending(f.root, f.env)));
    for (const s of [plan.digest.slice('sha256:'.length), second]) expect(said).toContain(`.izzy-ds/staging/${s} holds copies from an apply (sha256:${s}) that no record of this user's claims`);
    expect(readdirSync(at('.izzy-ds/staging')).sort()).toEqual([plan.digest.slice('sha256:'.length), second].sort());
    expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']);
  });
});
