import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { adoptPending, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { planRemove } from '../../src/lifecycle/remove.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { REPORTS, cliRun, filesOf, reportOf } from './helpers/report-cases.js';
import { TODAY, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { readTreeFoldersAndLinks as readTree, type TreeEntry } from './helpers/tree.js';
import { cliAt } from './helpers/printed.js';

// The kill sweep (Task 3, review rounds 1 and 2). An apply is killed at every disk-changing call it makes, before the
// call and right after it, and then recovered with `izzy-ds apply --rollback` or by applying again. A rollback is killed
// the same way and run again. Afterwards the team's files are byte-identical to before (rolled back) or to a clean apply,
// and nothing is left behind: no `.izzy-tmp-*` file, no staging folder, no lock or lock leftover, no pending record.
// Round 11, row 3: a rollback that keeps what it can't safely undo, killed at any point, reports the same kept list on the
// next run, and an apply after it writes nothing through a team link; an apply that finds a rollback stopped in its
// clean-up refuses, naming only `izzy-ds apply --rollback`, and the sweep follows that way out.
// IZZY_KILL_SWEEP=1 runs every point; by default every 9th, to keep the suite quick. Every repo and plan is a test input.
// Skipped on Windows: a run stopped right after `open` keeps its file open, and Windows can't delete an open file.
// Round 13, row 3: an apply that finds this user's record of a transaction the journal no longer lists (a begin killed
// between its record and its journal save) refuses, naming only `izzy-ds apply --rollback`; the sweep follows that way out
// too, then applies again. Round 13, row 1(a): a kept staging folder holds owner.json, which names the fixture's own
// per-user folder; trees from different fixtures are compared with that folder as <state>.
// Round 16: `--rollback --adopt` over a stopped apply whose per-user record is lost, killed at any point, then the way out
// as a person follows it: --rollback, and --adopt again when --rollback names it; the tree is as before, nothing left.
// Round 11, row 7: one test per scenario and recovery, each owning its fixtures and its stopped runs: afterEach stops a
// sweep a timeout left running, takes the fs hooks out, closes the stopped run's handles and drops every fixture the test
// made, so a timeout never breaks the next test. The limit isn't a performance budget: about 2 s per point, at least 30 min.
const STRIDE = process.env.IZZY_KILL_SWEEP === '1' ? 1 : 9;
const limit = (points: number, msPerPoint = 2_000) => Math.max(30 * 60_000, Math.ceil(points / STRIDE) * msPerPoint);
// A remove's point (a whole wire, then the remove) took 1.46 to 1.79 s alone (1458 to 1790 s for 1001 points, 2026-12-05):
// twice that, so a loaded machine doesn't time it out. By 2026-12-15 the remove had 1249 points, and a loaded machine took
// about 58 min for them, 2 min short of the limit 1001 points gave. 1259 points on 2026-12-26 (issue #234: its begin stages
// the journal too), at 1.25 to 1.41 s each.
const REMOVE_MS_PER_POINT = 3_600;
const STEPS: ApplyStep[] = [
  { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' },
  { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' },
  { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' },
  { kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit' },
  { kind: 'run', command: ['npm', 'install'], description: 'install' },
];

interface Scenario {
  f: Fixture;
  plan: Plan;
  original: Record<string, TreeEntry>;
}
// What a test owns: its fixtures, dropped in afterEach whatever happened, and whether it was stopped.
interface Own {
  aborted: boolean;
  fixtures: Set<Fixture>;
}
let own: Own = { aborted: false, fixtures: new Set() };
beforeEach(() => {
  own = { aborted: false, fixtures: new Set() };
});
afterEach(async () => {
  own.aborted = true; // a sweep a timeout left running makes no new fixture and stops at its next point
  await releaseStops();
  for (const f of own.fixtures) await dropFixture(f);
  own.fixtures.clear();
});
class Aborted extends Error {}
async function fixture(mine: Own): Promise<Fixture> {
  if (mine.aborted) throw new Aborted('the test is over');
  const f = await makeFixture();
  mine.fixtures.add(f);
  return f;
}
async function drop(mine: Own, f: Fixture): Promise<void> {
  mine.fixtures.delete(f);
  await dropFixture(f);
}

async function scenario(mine: Own, before: (root: string) => void = () => {}): Promise<Scenario> {
  const f = await fixture(mine);
  before(f.root);
  await writeRepoFile(f.root, 'AGENTS.md', '# Team\n');
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned(f, draft('init', STEPS, { packageManager: 'npm' }));
  return { f, plan, original: await readTree(f.root) };
}
const scopeOf = (f: Fixture) => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const noPlanFiles = (tree: Record<string, TreeEntry>) =>
  Object.fromEntries(Object.entries(tree).filter(([p]) => p !== '.izzy-ds/plan.json' && p !== '.izzy-ds/plan.diff'));
const recordOfRepo = (s: { f: Fixture }): unknown => {
  const file = pendingRecordPath(s.f.env);
  if (!existsSync(file)) return undefined;
  return (JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, unknown> }).transactions[realpathSync.native(s.f.root)];
};

// What a recovered repo and the per-user folder may still hold: no debris of any kind. `kept`: the staging folder a
// rollback kept for the team (kept.txt and the versions from before the apply), which stays.
async function debris(s: { f: Fixture }, kept: string | null = null): Promise<string[]> {
  const found: string[] = [];
  const tree = await readTree(s.f.root);
  // writeFileSafe's temp files and mkdirSafe's temp folders (round 6) alike: readTree lists folders too
  for (const p of Object.keys(tree)) if (path.basename(p).startsWith('.izzy-tmp-')) found.push(p);
  const staging = path.join(s.f.root, '.izzy-ds/staging');
  if (existsSync(staging)) {
    const names = readdirSync(staging);
    if (kept === null || names.length !== 1 || `.izzy-ds/staging/${names[0]}` !== kept) found.push(`.izzy-ds/staging (${names.join(', ')})`);
  }
  if ((await loadJournal(s.f.root)).pending !== null) found.push('journal pending');
  const state = userStateDir(s.f.env);
  for (const name of existsSync(state) ? readdirSync(state) : []) {
    if (name.includes('.lock') || name.startsWith('.izzy-tmp-')) found.push(`state/${name}`);
  }
  const pending = pendingRecordPath(s.f.env);
  if (existsSync(pending) && Object.keys((JSON.parse(readFileSync(pending, 'utf8')) as { transactions: object }).transactions).length > 0) found.push('state/pending.json');
  return found;
}

async function applied(mine: Own): Promise<Record<string, TreeEntry>> {
  const s = await scenario(mine);
  try {
    await applyPlan(s.f.root, applyOpts(s.f, s.plan));
    return await readTree(s.f.root);
  } finally {
    await drop(mine, s.f);
  }
}

const unfinished = (plan: Plan, root: string) => `the rollback of the apply ${plan.digest} stopped before it finished; run ${cliAt(root)} apply --rollback`;
const stoppedApply = (plan: Plan, root: string) => `the apply ${plan.digest} stopped before it finished; run ${cliAt(root)} apply --rollback`;
const messageOf = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);

// One sweep: a counting run, then every point (2 × calls − rejecting calls at STRIDE 1), each in a fresh scenario.
// `start` makes the scenario, `kill` is the run stopped at the point, `recover` checks what follows it and returns the
// failures. The self-check holds at STRIDE 1: every point counted is one where the run stopped.
async function sweep<S extends { f: Fixture }>(
  mine: Own,
  name: string,
  start: () => Promise<S>,
  kill: (s: S) => Promise<unknown>,
  recover: (s: S, point: string) => Promise<string[]>,
  every = STRIDE,
  first: (ops: number) => number = () => 1, // the first call stopped at (a sweep of a run's last calls only)
): Promise<{ ops: number; rejected: number; points: number; failures: string[] }> {
  const s0 = await start();
  const { ops, rejected } = await stopAt(scopeOf(s0.f), null, () => kill(s0));
  await drop(mine, s0.f);
  const failures: string[] = [];
  let points = 0;
  for (let n = Math.max(1, first(ops)); n <= ops; n++) {
    for (const after of [false, true]) {
      if ((2 * n + (after ? 1 : 0)) % every !== 0) continue;
      if (mine.aborted) return { ops, rejected, points, failures };
      const s = await start();
      const undo = selfReadsAsDead();
      const point = `${after ? 'after' : 'before'} call ${n} of ${name}`;
      try {
        const { stopped } = await stopAt(scopeOf(s.f), { n, after }, () => kill(s));
        if (!stopped) continue;
        points += 1; // round 6, row 4: only where the run stopped
        failures.push(...(await recover(s, point)));
      } catch (e) {
        if (!(e instanceof Aborted)) failures.push(`${point}: ${(e as Error).message}`);
      } finally {
        undo();
        await drop(mine, s.f);
      }
    }
  }
  if (STRIDE === 1) console.info(`kill sweep, ${name}: ${ops} calls, ${rejected} rejecting, ${points} kill points`);
  return { ops, rejected, points, failures };
}

// Row 3's way out, followed: an apply that refuses because a stopped rollback's clean-up is unfinished (round 11), or a
// transaction only this user's record holds (round 13), names only `izzy-ds apply --rollback`; that rollback then finishes.
// True when it was followed.
async function followUnfinished(s: Scenario, r: Error): Promise<boolean> {
  if (r.message !== unfinished(s.plan, s.f.root) && r.message !== stoppedApply(s.plan, s.f.root)) return false;
  await rollbackPending(s.f.root, s.f.env);
  return true;
}
// A tree with owner.json's per-user folder (each fixture's own) as <state>, and that folder's identity (round 15, row 3:
// its device and inode, and round 16, row 4, its birth time, each fixture's own) as <id>; staging's copy of the steps
// (round 16) with its start time as <time>.
const sameState = (s: Scenario, tree: Record<string, TreeEntry>): Record<string, TreeEntry> => {
  const same = (p: string, v: string) =>
    p.endsWith('/.izzy-ds/owner.json')
      ? v.split(realpathSync.native(path.dirname(userStateDir(s.f.env)))).join('<state>').replace(/"stateId": "\d+:\d+(:\d+)?"/, '"stateId": "<id>"')
      : p.endsWith('/.izzy-ds/transaction.json') // round 16: staging's copy of the steps, with the time its run began
        ? v.replace(/"startedAt": "[^"]*"/, '"startedAt": "<time>"')
        : v;
  return Object.fromEntries(Object.entries(tree).map(([p, e]) => [p, { ...e, value: same(p, e.value) }]));
};

// The expected points at STRIDE 1 (the self-check asserts the exact count): they only size each test's limit. Counted on
// 2026-12-26, every one but the remove's corrected: the others had stayed at older counts (a failing apply's at 600 for 861). The rollback's
// and the adopt's hold one call more since issue #139, the read of plan.json for what the commands left.
// `report` is the largest of its seven (281, 294, 207, 190, 253, 246, 533), counted on 2026-12-27.
const POINTS = { clean: 847, failing: 861, rollback: 232, rollbackLinked: 260, kept: 214, adopt: 264, runStep: 483, remove: 1259, overLocks: 296, report: 533 };

describe.skipIf(process.platform === 'win32')('the kill sweep', () => {
  for (const recover of ['rollback', 'apply'] as const) {
    it(`an apply killed at any point, then ${recover === 'rollback' ? '--rollback' : 'applied again'}: rolled back or applied, with nothing left behind`, async () => {
      const mine = own;
      const reference = await applied(mine);
      const r = await sweep(
        mine,
        `the apply, then ${recover}`,
        () => scenario(mine),
        (s) => applyPlan(s.f.root, applyOpts(s.f, s.plan)),
        async (s, point) => {
          const failures: string[] = [];
          if (recover === 'rollback') {
            await rollbackPending(s.f.root, s.f.env);
            const done = (await loadJournal(s.f.root)).entries.some((e) => e.id === s.plan.digest);
            const tree = await readTree(s.f.root);
            if (done ? JSON.stringify(noPlanFiles(tree)) !== JSON.stringify(reference) : JSON.stringify(tree) !== JSON.stringify(s.original)) {
              failures.push(`${point}: the tree is neither as before nor as applied`);
            }
          } else {
            const first = await applyPlan(s.f.root, applyOpts(s.f, s.plan)).catch((e: unknown) => e);
            // round 13, row 3: killed between its record and its journal save, it is rolled back first, then applied
            const r = first instanceof Error && (await followUnfinished(s, first)) ? await applyPlan(s.f.root, applyOpts(s.f, s.plan)) : (first as Awaited<ReturnType<typeof applyPlan>>);
            if (r instanceof Error) throw r;
            // killed after its last call, the run had finished: nothing is left to apply
            const finished = r.status === 'nothing-to-apply' && (await loadJournal(s.f.root)).entries.some((e) => e.id === s.plan.digest);
            if (!['applied', 'already-applied'].includes(r.status) && !finished) failures.push(`${point}: ${r.status}`);
            if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(reference)) failures.push(`${point}: the tree isn't the applied one`);
          }
          for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
          return failures;
        },
      );
      expect(r.ops).toBeGreaterThan(20);
      expect(r.points).toBeGreaterThan(0);
      if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected); // round 6, row 4
      expect(r.failures.join('\n')).toBe('');
    }, limit(POINTS.clean));
  }

  // Issue #232: the same plan with `.claude` a link to a folder of the repository that holds nothing. What the apply makes
  // below it is made in that folder, and a rollback leaves none of it there (every path is at its recorded place, so nothing
  // may be listed either): the tree is as before, the plan included, and applies. The sweep stops at the calls stopAt hooks
  // (node:fs/promises' disk-changing ones), not at a file handle's own write, sync or close.
  for (const recover of ['rollback, then applied again', 'applied again'] as const) {
    it(`an apply through a linked agent folder, killed at any point, then ${recover}: nothing of it left behind`, async () => {
      const mine = own;
      const linked = async (): Promise<Scenario> => {
        const s = await scenario(mine, (root) => {
          mkdirSync(path.join(root, 'tools/claude'), { recursive: true });
          symlinkSync('tools/claude', path.join(root, '.claude'));
        });
        expect([s.original['tools/claude'], s.original['.claude']]).toEqual([{ kind: 'folder', value: '' }, { kind: 'link', value: 'tools/claude' }]);
        return s;
      };
      const first = await linked();
      await applyPlan(first.f.root, applyOpts(first.f, first.plan));
      const reference = await readTree(first.f.root);
      await drop(mine, first.f);
      expect(reference['tools/claude/skills/izzy-ds/SKILL.md']?.value).toBe('skill\n');
      const r = await sweep(
        mine,
        `the apply through a link, then ${recover}`,
        linked,
        (s) => applyPlan(s.f.root, applyOpts(s.f, s.plan)),
        async (s, point) => {
          const failures: string[] = [];
          const isDone = async () => (await loadJournal(s.f.root)).entries.some((e) => e.id === s.plan.digest);
          if (recover !== 'applied again') {
            await rollbackPending(s.f.root, s.f.env);
            const tree = await readTree(s.f.root);
            if ((await isDone()) ? JSON.stringify(noPlanFiles(tree)) !== JSON.stringify(reference) : JSON.stringify(tree) !== JSON.stringify(s.original)) {
              failures.push(`${point}: rolled back, the tree is neither as before nor as applied`);
            }
            for (const d of await debris(s)) failures.push(`${point}: the rollback left ${d}`);
          }
          const first = await applyPlan(s.f.root, applyOpts(s.f, s.plan)).catch((e: unknown) => e);
          const r = first instanceof Error && (await followUnfinished(s, first)) ? await applyPlan(s.f.root, applyOpts(s.f, s.plan)) : (first as Awaited<ReturnType<typeof applyPlan>>);
          if (r instanceof Error) throw r;
          if (!['applied', 'already-applied'].includes(r.status) && !(r.status === 'nothing-to-apply' && (await isDone()))) failures.push(`${point}: ${r.status}`);
          if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(reference)) failures.push(`${point}: the tree isn't the applied one`);
          for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
          return failures;
        },
      );
      expect(r.ops).toBeGreaterThan(20);
      expect(r.points).toBeGreaterThan(0);
      if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
      expect(r.failures.join('\n')).toBe('');
    }, limit(POINTS.clean));
  }

  // Round 3, row 4: the run step fails, so the apply rolls back in-process. A kill inside that rollback is finished by the
  // next --rollback (always as before the plan) or apply: by then the command succeeds, so an apply may legitimately apply
  // the whole plan, but a rollback under way is finished instead, and nothing ever reports applied on a tree that is only
  // half applied. Round 4, row 9: applied again while the command still fails, it ends as before the plan, pending cleared.
  // Round 11, row 3: past the journal's clear, an apply refuses until --rollback has finished the clean-up; the sweep
  // follows that way out and checks the tree and the leftovers after it.
  for (const recover of ['rollback', 'apply', 'apply still failing'] as const) {
    it(`an apply whose run step fails, killed at any point, its rollback included, then ${recover}: never ends half applied`, async () => {
      const mine = own;
      const failing = () => fakeRunner(() => 1).runner;
      const reference = await applied(mine);
      const r = await sweep(
        mine,
        `the failing apply, then ${recover}`,
        () => scenario(mine),
        (s) => applyPlan(s.f.root, applyOpts(s.f, s.plan, { runner: failing() })),
        async (s, point) => {
          const failures: string[] = [];
          if (recover === 'rollback') {
            await rollbackPending(s.f.root, s.f.env);
            if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before the plan`);
          } else if (recover === 'apply still failing') {
            const r = await applyPlan(s.f.root, applyOpts(s.f, s.plan, { runner: failing() })).catch((e: unknown) => e);
            if (!(r instanceof Error)) failures.push(`${point}: reported ${(r as { status: string }).status}`);
            else await followUnfinished(s, r);
            if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before the plan`);
          } else {
            const rollingBack = ((await loadJournal(s.f.root)).pending as { rollingBack?: boolean } | null)?.rollingBack === true;
            const r = await applyPlan(s.f.root, applyOpts(s.f, s.plan)).catch((e: unknown) => e);
            const status = (r as { status?: string }).status;
            if (r instanceof Error) await followUnfinished(s, r);
            const tree = JSON.stringify(await readTree(s.f.root));
            if (status === 'applied' || status === 'already-applied') {
              if (rollingBack) failures.push(`${point}: re-applied a plan whose rollback was under way`);
              if (tree !== JSON.stringify(reference)) failures.push(`${point}: reported ${status} on a tree that isn't the applied one`);
            } else if (tree !== JSON.stringify(s.original)) {
              failures.push(`${point}: not applied, and the tree isn't as before the plan`);
            }
          }
          for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
          return failures;
        },
      );
      expect(r.ops).toBeGreaterThan(20);
      expect(r.points).toBeGreaterThan(0);
      if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
      expect(r.failures.join('\n')).toBe('');
    }, limit(POINTS.failing));
  }

  it('a rollback killed at any point is finished by the next --rollback, with nothing left behind', async () => {
    const mine = own;
    const begun = async () => {
      const s = await scenario(mine);
      await beginTransaction(s.f.root, s.plan, s.f.env);
      for (const i of [0, 1, 2, 3]) await applyStepAt(s.f.root, s.plan, i, applyOpts(s.f, s.plan));
      return s;
    };
    const r = await sweep(
      mine,
      'the rollback',
      begun,
      (s) => rollbackPending(s.f.root, s.f.env),
      async (s, point) => {
        const failures: string[] = [];
        await rollbackPending(s.f.root, s.f.env);
        if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before`);
        for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
        return failures;
      },
      Math.max(1, Math.floor(STRIDE / 3)),
    );
    expect(r.ops).toBeGreaterThan(5);
    if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
    expect(r.failures.join('\n')).toBe('');
  }, limit(POINTS.rollback));

  // Issue #256: the same below a linked agent folder. Every path is at its recorded place, so the next --rollback may list
  // nothing (it would throw): not a file the first one deleted before it was killed among the folders it removed
  it('a rollback through a linked agent folder, killed at any point, is finished by the next --rollback, with nothing said and nothing left behind', async () => {
    const mine = own;
    const begun = async () => {
      const s = await scenario(mine, (root) => {
        mkdirSync(path.join(root, 'tools/claude'), { recursive: true });
        symlinkSync('tools/claude', path.join(root, '.claude'));
      });
      await beginTransaction(s.f.root, s.plan, s.f.env);
      for (const i of [0, 1, 2, 3]) await applyStepAt(s.f.root, s.plan, i, applyOpts(s.f, s.plan));
      expect(existsSync(path.join(s.f.root, 'tools/claude/skills/izzy-ds/SKILL.md'))).toBe(true);
      return s;
    };
    const r = await sweep(
      mine,
      'the rollback through a link',
      begun,
      (s) => rollbackPending(s.f.root, s.f.env),
      async (s, point) => {
        const failures: string[] = [];
        await rollbackPending(s.f.root, s.f.env);
        if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before`);
        for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
        return failures;
      },
      Math.max(1, Math.floor(STRIDE / 3)),
    );
    expect(r.ops).toBeGreaterThan(5);
    if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
    expect(r.failures.join('\n')).toBe('');
  }, limit(POINTS.rollbackLinked));

  it('an adopt killed at any point (the record lost) is finished by --rollback, or --adopt when that names it, with nothing left behind', async () => {
    const mine = own;
    const lost = async () => {
      const s = await scenario(mine);
      await beginTransaction(s.f.root, s.plan, s.f.env);
      for (const i of [0, 1, 2, 3]) await applyStepAt(s.f.root, s.plan, i, applyOpts(s.f, s.plan));
      rmSync(pendingRecordPath(s.f.env)); // the record lost: only staging's copy of the steps can roll it back
      return s;
    };
    const r = await sweep(
      mine,
      'the adopt',
      lost,
      (s) => adoptPending(s.f.root, s.f.env),
      async (s, point) => {
        const failures: string[] = [];
        const first = await rollbackPending(s.f.root, s.f.env).catch((e: unknown) => e);
        if (first instanceof Error) {
          if (!first.message.endsWith(`run ${cliAt(s.f.root)} apply --rollback --adopt`)) failures.push(`${point}: --rollback said ${first.message}`);
          else await adoptPending(s.f.root, s.f.env);
        }
        if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before`);
        for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
        return failures;
      },
      Math.max(1, Math.floor(STRIDE / 3)),
    );
    expect(r.ops).toBeGreaterThan(5);
    if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
    expect(r.failures.join('\n')).toBe('');
  }, limit(POINTS.adopt));

  // Round 17, row 4: a run step that rewrites a journaled file (the apply's own change, `npm reformatted`), the apply killed at
  // every call, then recovered as a person does: --adopt with the record removed (staging's copy of the steps is all there
  // is), or the owner's --rollback from its record. transaction.json gets every result before the record does, so once either
  // copy holds the run step's state, the change is the apply's own and is reverted, whichever copy the rollback reads. Killed
  // after the command but before either copy recorded its state, the change is kept as a conflict, listed with its copy
  // (the class a kill while the command runs leaves, round 9). A begin killed before its journal save, the record removed,
  // leaves a staging folder no `pending` ties to a run: listed and kept, never taken over (row 5).
  const runSteps: ApplyStep[] = [
    { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' },
    { kind: 'run', command: ['npm', 'install'], description: 'install' },
    { kind: 'create', path: 'docs/y.md', contents: 'y\n', owner: 'project' },
  ];
  const REFORMATTED = 'x2\nnpm reformatted\n';
  async function runStepScenario(mine: Own): Promise<Scenario> {
    const f = await fixture(mine);
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', runSteps, { packageManager: 'npm' }));
    return { f, plan, original: await readTree(f.root) };
  }
  const rewriting = (s: Scenario) =>
    fakeRunner(() => {
      writeFileSync(path.join(s.f.root, 'docs/x.md'), REFORMATTED); // the apply's own run step rewrites a journaled file
      return 0;
    }).runner;
  for (const recover of ['--adopt, the record removed', "the owner's --rollback"] as const) {
    it(`row 4: an apply whose run step rewrites a journaled file, killed at any point, then ${recover}: the step's change is the apply's own once recorded`, async () => {
      const mine = own;
      const applyRef = await runStepScenario(mine);
      await applyPlan(applyRef.f.root, applyOpts(applyRef.f, applyRef.plan, { runner: rewriting(applyRef) }));
      const reference = await readTree(applyRef.f.root);
      await drop(mine, applyRef.f);
      const classes = { reverted: 0, applied: 0, unrecorded: 0, untied: 0 };
      const state = sha256(REFORMATTED);
      const r = await sweep(
        mine,
        `the run-step apply, then ${recover}`,
        () => runStepScenario(mine),
        (s) => applyPlan(s.f.root, applyOpts(s.f, s.plan, { runner: rewriting(s) })),
        async (s, point) => {
          const failures: string[] = [];
          const at = (rel: string) => path.join(s.f.root, rel);
          const journal = await loadJournal(s.f.root);
          const applied = journal.entries.some((e) => e.id === s.plan.digest);
          const stepsFile = at(`${stagingDir(s.plan.digest)}/.izzy-ds/transaction.json`);
          const steps = existsSync(stepsFile) ? (JSON.parse(readFileSync(stepsFile, "utf8")) as { results: Record<string, (string | null)[]>; byStep?: Record<string, [number, string | null][]>; backups: Record<string, unknown> }) : null;
          // row 5: a genuine transaction.json has a state for every path it may touch, and the manifest, at every point
          for (const p of steps === null ? [] : [...Object.keys(steps.backups), '.izzy-ds/manifest.json']) {
            if (!(steps!.results[p]?.length ?? 0)) failures.push(`${point}: transaction.json lists no state for ${p}`);
          }
          const record = recordOfRepo(s) as { results?: Record<string, (string | null)[]>; byStep?: Record<string, [number, string | null][]> } | undefined;
          // Codex re-check 3 (S1-6): a run step's state is listed under its step index (byStep), beside `results`
          const listsState = (t: typeof record | null) => [...(t?.results?.["docs/x.md"] ?? []), ...(t?.byStep?.["docs/x.md"] ?? []).map(([, d]) => d)].includes(state);
          const stepsHas = listsState(steps);
          const recordHas = listsState(record);
          // the order of the two writes: staging's copy first, so the record never holds a state the copy doesn't
          if (recordHas && !stepsHas && !applied) failures.push(`${point}: the record holds the run step's state, staging's copy of the steps doesn't`);
          const recorded = stepsHas || (recover !== '--adopt, the record removed' && recordHas);
          const changed = readFileSync(at('docs/x.md'), 'utf8') === REFORMATTED;
          const pendingBefore = journal.pending;
          if (recover === '--adopt, the record removed' && existsSync(pendingRecordPath(s.f.env))) rmSync(pendingRecordPath(s.f.env));
          const said: string[] = [];
          const first = await rollbackPending(s.f.root, s.f.env).catch((e: unknown) => e);
          said.push(messageOf(first));
          if (first instanceof Error && first.message.endsWith(`run ${cliAt(s.f.root)} apply --rollback --adopt`)) said.push(messageOf(await adoptPending(s.f.root, s.f.env).catch((e: unknown) => e)));
          const tree = await readTree(s.f.root);
          const docs = (t: Record<string, TreeEntry>) => Object.fromEntries(Object.entries(t).filter(([p]) => p.startsWith('docs/')));
          if (applied) {
            classes.applied += 1;
            if (JSON.stringify(docs(tree)) !== JSON.stringify(docs(reference))) failures.push(`${point}: applied, but the files aren't the applied ones`);
            return failures;
          }
          if (pendingBefore === null && recover === '--adopt, the record removed') {
            // a begin killed before its journal save: nothing was changed; the folder, if any, is listed and kept
            classes.untied += 1;
            if (JSON.stringify(docs(tree)) !== JSON.stringify(docs(s.original))) failures.push(`${point}: begun only, but the files changed`);
            return failures;
          }
          if (changed && !recorded) {
            classes.unrecorded += 1;
            if (tree['docs/x.md']?.value !== REFORMATTED || !said.some((m) => m.includes('docs/x.md: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is '))) {
              failures.push(`${point}: the unrecorded run-step change isn't kept and listed with its copy (${said.join(' | ')})`);
            }
            return failures;
          }
          classes.reverted += 1;
          if (JSON.stringify(docs(tree)) !== JSON.stringify(docs(s.original))) failures.push(`${point}: the files aren't as before (${said.join(' | ')})`);
          for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
          return failures;
        },
        Math.max(1, Math.floor(STRIDE / 3)),
      );
      if (STRIDE === 1) console.info(`kill sweep, row 4 (${recover}): ${JSON.stringify(classes)}`);
      expect(r.ops).toBeGreaterThan(20);
      if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
      expect(classes.reverted).toBeGreaterThan(0);
      expect(r.failures.join('\n')).toBe('');
    }, limit(POINTS.runStep));
  }

  // Round 11, row 3 (M-1): a run stopped after four steps, then the team edits a created file (a conflict with no copy) and
  // a begin-time file (a conflict with its copy), puts a link to its own folder where the apply made docs/lnk, and makes
  // newdir, which the plan needed, with its own file in it. A --rollback keeps all four and lists them, and restores
  // docs/y.md. Killed at any point, the next run reports the same list; after the record is dropped (the clean-up's last
  // step) the rollback is over, and kept.txt holds the list. Nothing is ever written through the link.
  const keptSteps: ApplyStep[] = [
    { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' },
    { kind: 'create', path: 'docs/lnk/c.md', contents: 'c\n', owner: 'project' },
    { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' },
    { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y2\n', description: 'edit' },
    { kind: 'create', path: 'newdir/b.md', contents: 'b\n', owner: 'project' },
  ];
  async function keptScenario(mine: Own): Promise<Scenario> {
    const f = await fixture(mine);
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', keptSteps));
    const original = await readTree(f.root);
    await beginTransaction(f.root, plan, f.env);
    for (const i of [0, 1, 2, 3]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
    const at = (rel: string) => path.join(f.root, rel);
    writeFileSync(at('docs/new/a.md'), 'a\nthe team adds a line\n');
    writeFileSync(at('docs/x.md'), 'x2\nthe team adds a line\n');
    rmSync(at('docs/lnk'), { recursive: true });
    mkdirSync(at('docs/lnk-real'));
    symlinkSync('lnk-real', at('docs/lnk'));
    mkdirSync(at('newdir'));
    writeFileSync(at('newdir/team.md'), "the team's file\n");
    return { f, plan, original };
  }
  // Issue #300: a rollback over the two locks a killed apply left (the user's and the repository's), killed at any point, those
  // of each lock's takeover included, and the run that clears a dead takeover lock killed as well, right after it moved it
  // aside: the next one finishes with nothing to do by hand, and no lock, nor what a lock was moved to, is left.
  it("a rollback over a killed apply's locks, killed at any point: the next one finishes, with nothing to do by hand", async () => {
    const mine = own;
    const undo = selfReadsAsDead(); // the apply is killed in `start` already
    try {
      const start = async () => {
        const s = await scenario(mine);
        const last = (op: string, args: readonly string[]) => op === 'rename' && args[1]!.endsWith('SKILL.md');
        expect((await stopAt(scopeOf(s.f), { n: 1, after: true }, () => applyPlan(s.f.root, applyOpts(s.f, s.plan)), last)).stopped).toBe(true);
        return s;
      };
      const left = (s: Scenario) => [userStateDir(s.f.env), path.join(s.f.root, '.izzy-ds')].flatMap((d) => (existsSync(d) ? readdirSync(d) : [])).filter((n) => n.endsWith('.takeover')).length;
      let takeovers = 0;
      let twice = 0;
      const r = await sweep(mine, "the rollback over a killed apply's locks", start, (s) => rollbackPending(s.f.root, s.f.env), async (s, point) => {
        const failures: string[] = [];
        if (left(s) > 0) {
          takeovers++;
          const moved = (op: string, args: readonly string[]) => op === 'rename' && args[1]!.includes('.takeover.dead-');
          if ((await stopAt(scopeOf(s.f), { n: 1, after: true }, () => rollbackPending(s.f.root, s.f.env), moved)).stopped) twice++;
        }
        await rollbackPending(s.f.root, s.f.env);
        if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before the apply`);
        for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
        for (const n of readdirSync(path.join(s.f.root, '.izzy-ds'))) if (n.startsWith('apply.lock')) failures.push(`${point}: left .izzy-ds/${n}`);
        return failures;
      }, Math.max(1, Math.floor(STRIDE / 3)));
      if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
      if (STRIDE === 1) console.info(`takeover locks left: ${takeovers}, their clearing killed too: ${twice}`);
      expect(r.failures.join('\n')).toBe('');
      expect(Math.min(takeovers, twice)).toBeGreaterThan(0);
    } finally {
      undo();
    }
  }, limit(POINTS.overLocks));

  // Issue #309: each kind of report, its run killed at any point: that run had said it, whole, or the next rollback says it, with
  // the exit code the first would have had; no file differs, whichever run ended it. A listing (the third) is #314's rollback too.
  for (const { name, start, opts = { rollback: true }, code, again, next: then, install } of REPORTS) {
    it(`a run with something to say (${name}), killed at any point: it was said, or the next --rollback says it`, async () => {
      const mine = own;
      const undo = selfReadsAsDead(); // the runs before it are killed in `start` already
      // each fixture has its own root, and its plan its own digest
      const plain = (s: { f: Fixture }, text: string) => text.replaceAll(realpathSync.native(s.f.root), '<root>').replaceAll(s.f.root, '<root>').replaceAll(/sha256:[0-9a-f]{64}|staging\/[0-9a-f]{64}/g, '<id>');
      try {
        type Run = { f: Fixture; run?: ReturnType<typeof cliRun> };
        const begin = async (): Promise<Run> => {
          const f = await fixture(mine);
          await start(f);
          return { f };
        };
        const kill = (s: Run) => (s.run = cliRun(s.f, opts, install)).ended;
        const ref = await begin();
        expect(await kill(ref)).toBe(code);
        const expected = { files: plain(ref, JSON.stringify(filesOf(ref.f))), report: reportOf(plain(ref, ref.run!.said())).join('\n') };
        await drop(mine, ref.f);
        expect(expected.report).toContain(again ?? '');
        const r = await sweep(mine, `the report of ${name}`, begin, kill, async (s, point) => {
          const failures: string[] = [];
          const over = recordOfRepo(s) === undefined;
          const next = cliRun(s.f, { rollback: true });
          const ended = await next.ended;
          const said = plain(s, over ? s.run!.said() : next.said());
          const nothing = install !== undefined && !s.run!.ran(); // killed before its command had left anything: no word on it is right, and one too many is
          const says = over ? again : (then?.says ?? again);
          const right = says === undefined ? reportOf(said).join('\n') === expected.report : said.includes(says);
          if (!nothing && !right) failures.push(`${point}: ${over ? 'the killed run' : 'the next one'} said ${said}`);
          if (ended !== (over ? 0 : (then?.code ?? code))) failures.push(`${point}: the next one ended with ${ended}`);
          if (plain(s, JSON.stringify(filesOf(s.f))) !== expected.files) failures.push(`${point}: the files differ`);
          if (recordOfRepo(s) !== undefined) failures.push(`${point}: the record is still there`);
          return failures;
        });
        expect(r.points).toBeGreaterThan(0);
        if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
        expect(r.failures.join('\n')).toBe('');
      } finally {
        undo();
      }
    }, limit(POINTS.report));
  }

  for (const recover of ['rollback', 'apply'] as const) {
    it(`a rollback that keeps what it can't safely undo, killed at any point, then ${recover === 'rollback' ? '--rollback' : 'apply'}: the same kept list, nothing through the link`, async () => {
      const mine = own;
      // the list says where the team's link leads (issue #224), by its real path: each fixture's own root
      const rootless = (s: Scenario, x: string) => x.replaceAll(realpathSync.native(s.f.root), '<root>');
      // the reference: the same rollback, never stopped
      const ref = await keptScenario(mine);
      const expected = rootless(ref, messageOf(await rollbackPending(ref.f.root, ref.f.env).catch((e: unknown) => e)));
      const list = expected.replace(/^the rollback finished, but /, '');
      const finalTree = rootless(ref, JSON.stringify(sameState(ref, await readTree(ref.f.root))));
      const kept = stagingDir(ref.plan.digest);
      const note = rootless(ref, readFileSync(path.join(ref.f.root, kept, '.izzy-ds/kept.txt'), 'utf8'));
      await drop(mine, ref.f);
      expect(expected).toMatch(/^the rollback finished, but izzy-ds kept what it couldn't safely undo: /);
      for (const p of ['docs/new/a.md: ', 'docs/x.md: ', 'docs/lnk/c.md: ', 'docs/lnk: ', 'newdir: ']) expect(list).toContain(p);
      const r = await sweep(
        mine,
        `the keeping rollback, then ${recover}`,
        () => keptScenario(mine),
        (s) => rollbackPending(s.f.root, s.f.env),
        async (s, point) => {
          const failures: string[] = [];
          const over = recordOfRepo(s) === undefined; // the record dropped: the clean-up's last step was done
          const said: string[] = [];
          if (recover === 'apply') {
            const r = await applyPlan(s.f.root, applyOpts(s.f, s.plan)).catch((e: unknown) => e);
            if (!(r instanceof Error)) failures.push(`${point}: the apply reported ${messageOf(r)}`);
            said.push(rootless(s, messageOf(r)));
          }
          said.push(rootless(s, messageOf(await rollbackPending(s.f.root, s.f.env).catch((e: unknown) => e))));
          if (over) {
            if (said.some((m) => m.includes(list))) failures.push(`${point}: reported a list once the rollback was over`);
            if (said[said.length - 1] !== 'finished []') failures.push(`${point}: --rollback said ${said[said.length - 1]}`);
          } else if (!said.some((m) => m.endsWith(list))) {
            failures.push(`${point}: no run reported the kept list (${said.join(' | ')})`);
          }
          if (existsSync(path.join(s.f.root, 'docs/lnk-real/c.md'))) failures.push(`${point}: written through the team's link`);
          const tree = await readTree(s.f.root);
          if (rootless(s, JSON.stringify(sameState(s, tree))) !== finalTree) failures.push(`${point}: the tree isn't the rolled-back one`);
          if (rootless(s, readFileSync(path.join(s.f.root, kept, '.izzy-ds/kept.txt'), 'utf8')) !== note) failures.push(`${point}: kept.txt isn't the full list`);
          for (const d of await debris(s, kept)) failures.push(`${point}: left ${d}`);
          return failures;
        },
        Math.max(1, Math.floor(STRIDE / 3)),
      );
      expect(r.ops).toBeGreaterThan(5);
      if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
      expect(r.failures.join('\n')).toBe('');
    }, limit(POINTS.kept));
  }
});

// Plan 3 Task 16: a remove killed at any point, its commit and the clean-up that deletes the manifest and the journal
// last included, then --rollback or applied again: the tree is as before the remove (rolled back) or as a clean remove
// leaves it (finished), with nothing left behind. The scenario is `izzy-ds init`'s wire plan applied with a fake runner
// over a team AGENTS.md and package.json (test inputs), then the remove planned over it. It is long (a whole wire and
// remove per point), so it runs only under IZZY_KILL_SWEEP=1, never in the default suite; 'the end of a remove' below
// sweeps its last calls in the default suite.
const TEAM = { 'package.json': '{\n  "name": "sweep-app",\n  "version": "1.0.0",\n  "private": true\n}\n', 'AGENTS.md': '# Team (test input)\n' };
async function removeScenario(mine: Own): Promise<Scenario> {
  const f = await fixture(mine);
  for (const [p, t] of Object.entries(TEAM)) await writeRepoFile(f.root, p, t);
  const wired = await planWire(f.root, 'init', { createdAt: `${TODAY}T09:00:00.000Z`, agents: ['claude-code'] }, { adapters: [], env: f.env });
  await recordPlan(f.root, wired, f.env);
  await writePlan(f.root, wired, f.env);
  await applyPlan(f.root, applyOpts(f, wired, { consented: true }));
  const plan = await planRemove(f.root, { createdAt: `${TODAY}T10:00:00.000Z` }, { env: f.env });
  if (plan.conflicts.length > 0) throw new Error(`the remove plan lists conflicts: ${JSON.stringify(plan.conflicts)}`);
  await writePlan(f.root, plan, f.env);
  return { f, plan, original: await readTree(f.root) };
}
const removeOpts = (s: Scenario) => applyOpts(s.f, s.plan, { consented: true });
// the remove's commit happened: its journal entry is written with nothing pending, or the clean-up deleted the journal
const removeCommitted = (s: Scenario): boolean => {
  const file = path.join(s.f.root, '.izzy-ds', 'journal.json');
  if (!existsSync(file)) return true;
  const text = readFileSync(file, 'utf8');
  const journal = JSON.parse(text) as { pending?: unknown; entries: { id: string }[] };
  return (journal.pending ?? null) === null && journal.entries.at(-1)?.id === s.plan.digest;
};
// What follows a remove stopped at `point`, then --rollback or applied again: the failures.
async function recoverRemove(s: Scenario, point: string, recover: 'rollback' | 'apply', reference: Record<string, TreeEntry>): Promise<string[]> {
  const failures: string[] = [];
  // review 1, R16: whether the stop came after the commit (the journal names the remove applied, or the clean-up
  // deleted it), read before recovery: before it, --rollback must give back the tree as before the remove (its
  // plan files kept, as for every plan kind); after it, both recoveries must finish the removal
  const committed = removeCommitted(s);
  if (recover === 'rollback') await rollbackPending(s.f.root, s.f.env);
  else {
    const first = await applyPlan(s.f.root, removeOpts(s)).catch((e: unknown) => e);
    if (first instanceof Error && (await followUnfinished(s, first))) await applyPlan(s.f.root, removeOpts(s));
    else if (first instanceof Error) throw first;
  }
  const tree = await readTree(s.f.root);
  const removed = JSON.stringify(tree) === JSON.stringify(reference);
  const before = JSON.stringify(tree) === JSON.stringify(s.original);
  if (committed && !removed) failures.push(`${point}: stopped after the commit, then ${recover}: the remove isn't finished`);
  if (!committed && recover === 'rollback' && !before) failures.push(`${point}: stopped before the commit, then --rollback: the tree isn't as before the remove`);
  if (!committed && recover === 'apply' && !removed) failures.push(`${point}: applied again, the remove isn't finished`);
  for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
  return failures;
}
// The tree a clean remove leaves.
async function removedTree(mine: Own): Promise<Record<string, TreeEntry>> {
  const ref = await removeScenario(mine);
  await applyPlan(ref.f.root, removeOpts(ref));
  const reference = await readTree(ref.f.root);
  await drop(mine, ref.f);
  return reference;
}

// Gate finding (kill sweep on 9cb6f17): a remove stopped in its last calls, the release of the per-user record lock after
// its record is dropped (renamed away, then deleted), then applied again, left that lock or its renamed-away folder: the
// apply found nothing to apply and never took the lock that sweeps a dead holder's. In the default suite: every point of
// the remove's last 14 calls, then applied again (--rollback took the lock already, and the whole sweep covers it).
describe.skipIf(process.platform === 'win32')('the end of a remove', () => {
  it("a remove killed in its last calls (the record lock's release), then applied again: nothing left behind", async () => {
    const mine = own;
    const reference = await removedTree(mine);
    const r = await sweep(
      mine,
      'the end of the remove, then apply',
      () => removeScenario(mine),
      (s) => applyPlan(s.f.root, removeOpts(s)),
      (s, point) => recoverRemove(s, point, 'apply', reference),
      1,
      (ops) => ops - 13,
    );
    expect(r.points).toBeGreaterThanOrEqual(26);
    expect(r.failures.join('\n')).toBe('');
  }, 10 * 60_000);
});

describe.runIf(process.env.IZZY_KILL_SWEEP === '1' && process.platform !== 'win32')('the kill sweep of a remove', () => {
  for (const recover of ['rollback', 'apply'] as const) {
    it(`a remove killed at any point, then ${recover === 'rollback' ? '--rollback' : 'applied again'}: as before it, or fully removed, with nothing left behind`, async () => {
      const mine = own;
      const reference = await removedTree(mine);
      const r = await sweep(
        mine,
        `the remove, then ${recover}`,
        () => removeScenario(mine),
        (s) => applyPlan(s.f.root, removeOpts(s)),
        (s, point) => recoverRemove(s, point, recover, reference),
      );
      expect(r.ops).toBeGreaterThan(20);
      expect(r.points).toBeGreaterThan(0);
      if (STRIDE === 1) expect(r.points).toBe(2 * r.ops - r.rejected);
      expect(r.failures.join('\n')).toBe('');
    }, limit(POINTS.remove, REMOVE_MS_PER_POINT));
  }
});
