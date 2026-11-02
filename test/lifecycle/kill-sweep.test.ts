import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { readTreeAndFolders as readTree } from './helpers/tree.js';

// The kill sweep (Task 3, review rounds 1 and 2). An apply is killed at every disk-changing call it makes, before the
// call and right after it, and then recovered with `izzy-ds apply --rollback` or by applying again. A rollback is killed
// the same way and run again. Afterwards the team's files are byte-identical to before (rolled back) or to a clean apply,
// and nothing is left behind: no `.izzy-tmp-*` file, no staging folder, no lock or lock leftover, no pending record.
// IZZY_KILL_SWEEP=1 runs every point; by default every 9th, to keep the suite quick. Every repo and plan is a test input.
// Skipped on Windows: a run stopped right after `open` keeps its file open, and Windows can't delete an open file.
const STRIDE = process.env.IZZY_KILL_SWEEP === '1' ? 1 : 9;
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
  original: Record<string, string>;
}
async function scenario(): Promise<Scenario> {
  const f = await makeFixture();
  await writeRepoFile(f.root, 'AGENTS.md', '# Team\n');
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned(f, draft('init', STEPS, { packageManager: 'npm' }));
  return { f, plan, original: await readTree(f.root) };
}
const scopeOf = (f: Fixture) => [f.root, realpathSync(f.root), f.home, realpathSync(f.home)];
const noPlanFiles = (tree: Record<string, string>) =>
  Object.fromEntries(Object.entries(tree).filter(([p]) => p !== '.izzy-ds/plan.json' && p !== '.izzy-ds/plan.diff'));

// What a recovered repo and the per-user folder may still hold: no debris of any kind.
async function debris(s: Scenario): Promise<string[]> {
  const found: string[] = [];
  const tree = await readTree(s.f.root);
  // writeFileSafe's temp files and mkdirSafe's temp folders (round 6) alike: readTree lists folders too
  for (const p of Object.keys(tree)) if (path.basename(p).startsWith('.izzy-tmp-')) found.push(p);
  if (existsSync(path.join(s.f.root, '.izzy-ds/staging'))) found.push('.izzy-ds/staging');
  if ((await loadJournal(s.f.root)).pending !== null) found.push('journal pending');
  const state = userStateDir(s.f.env);
  for (const name of existsSync(state) ? readdirSync(state) : []) {
    if (name.includes('.lock') || name.startsWith('.izzy-tmp-')) found.push(`state/${name}`);
  }
  const pending = pendingRecordPath(s.f.env);
  if (existsSync(pending) && Object.keys((JSON.parse(readFileSync(pending, 'utf8')) as { transactions: object }).transactions).length > 0) found.push('state/pending.json');
  return found;
}

async function applied(): Promise<Record<string, string>> {
  const s = await scenario();
  try {
    await applyPlan(s.f.root, applyOpts(s.f, s.plan));
    return await readTree(s.f.root);
  } finally {
    await dropFixture(s.f);
  }
}

describe.skipIf(process.platform === 'win32')('the kill sweep', () => {
  it('an apply killed at any point is rolled back, or applied again, with nothing left behind', async () => {
    const reference = await applied();
    const s0 = await scenario();
    const { ops, rejected } = await stopAt(scopeOf(s0.f), null, () => applyPlan(s0.f.root, applyOpts(s0.f, s0.plan)));
    await dropFixture(s0.f);
    expect(ops).toBeGreaterThan(20);
    const failures: string[] = [];
    let points = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [false, true]) {
        if ((2 * n + (after ? 1 : 0)) % STRIDE !== 0) continue;
        for (const recover of ['rollback', 'apply'] as const) {
          const s = await scenario();
          const undo = selfReadsAsDead();
          const point = `${after ? 'after' : 'before'} call ${n}, then ${recover}`;
          try {
            const { stopped } = await stopAt(scopeOf(s.f), { n, after }, () => applyPlan(s.f.root, applyOpts(s.f, s.plan)));
            if (!stopped) continue;
            points += 1;
            if (recover === 'rollback') {
              await rollbackPending(s.f.root, s.f.env);
              const done = (await loadJournal(s.f.root)).entries.some((e) => e.id === s.plan.digest);
              const tree = await readTree(s.f.root);
              if (done ? JSON.stringify(noPlanFiles(tree)) !== JSON.stringify(reference) : JSON.stringify(tree) !== JSON.stringify(s.original)) {
                failures.push(`${point}: the tree is neither as before nor as applied`);
              }
            } else {
              const r = await applyPlan(s.f.root, applyOpts(s.f, s.plan));
              // killed after its last call, the run had finished: nothing is left to apply
              const finished = r.status === 'nothing-to-apply' && (await loadJournal(s.f.root)).entries.some((e) => e.id === s.plan.digest);
              if (!['applied', 'already-applied'].includes(r.status) && !finished) failures.push(`${point}: ${r.status}`);
              if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(reference)) failures.push(`${point}: the tree isn't the applied one`);
            }
            for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
          } catch (e) {
            failures.push(`${point}: ${(e as Error).message}`);
          } finally {
            undo();
            await dropFixture(s.f);
          }
        }
      }
    }
    expect(points).toBeGreaterThan(0);
    if (STRIDE === 1) {
      console.info(`kill sweep: ${ops} apply calls, ${points / 2} apply kill points, each recovered by rollback and by apply`);
      expect(points / 2).toBe(2 * ops - rejected); // round 6, row 4: every point counted is one where the run stopped
    }
    expect(failures).toEqual([]);
  }, 600_000);

  it('an apply whose run step fails, killed at any point, its rollback included, never ends half applied', async () => {
    // round 3, row 4: the run step fails, so the apply rolls back in-process. A kill inside that rollback is finished by the
    // next --rollback (always as before the plan) or apply: by then the command succeeds, so an apply may legitimately
    // apply the whole plan, but a rollback under way is finished instead, and nothing ever reports applied on a tree that
    // is only half applied.
    const failing = () => fakeRunner(() => 1).runner;
    const reference = await applied();
    const s0 = await scenario();
    const { ops, rejected } = await stopAt(scopeOf(s0.f), null, () => applyPlan(s0.f.root, applyOpts(s0.f, s0.plan, { runner: failing() })));
    await dropFixture(s0.f);
    expect(ops).toBeGreaterThan(20);
    const failures: string[] = [];
    let points = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [false, true]) {
        if ((2 * n + (after ? 1 : 0)) % STRIDE !== 0) continue;
        for (const recover of ['rollback', 'apply', 'apply still failing'] as const) {
          const s = await scenario();
          const undo = selfReadsAsDead();
          const point = `${after ? 'after' : 'before'} call ${n} of the failing apply, then ${recover}`;
          try {
            const { stopped } = await stopAt(scopeOf(s.f), { n, after }, () => applyPlan(s.f.root, applyOpts(s.f, s.plan, { runner: failing() })));
            if (!stopped) continue;
            points += 1;
            if (recover === 'rollback') {
              await rollbackPending(s.f.root, s.f.env);
              if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before the plan`);
            } else if (recover === 'apply still failing') {
              // round 4, row 9: applied again while the command still fails, it ends as before the plan, pending cleared
              const r = await applyPlan(s.f.root, applyOpts(s.f, s.plan, { runner: failing() })).catch((e: unknown) => e);
              if (!(r instanceof Error)) failures.push(`${point}: reported ${(r as { status: string }).status}`);
              if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before the plan`);
            } else {
              const rollingBack = ((await loadJournal(s.f.root)).pending as { rollingBack?: boolean } | null)?.rollingBack === true;
              const r = await applyPlan(s.f.root, applyOpts(s.f, s.plan)).catch((e: unknown) => e);
              const status = (r as { status?: string }).status;
              const tree = JSON.stringify(await readTree(s.f.root));
              if (status === 'applied' || status === 'already-applied') {
                if (rollingBack) failures.push(`${point}: re-applied a plan whose rollback was under way`);
                if (tree !== JSON.stringify(reference)) failures.push(`${point}: reported ${status} on a tree that isn't the applied one`);
              } else if (tree !== JSON.stringify(s.original)) {
                failures.push(`${point}: not applied, and the tree isn't as before the plan`);
              }
            }
            for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
          } catch (e) {
            failures.push(`${point}: ${(e as Error).message}`);
          } finally {
            undo();
            await dropFixture(s.f);
          }
        }
      }
    }
    if (STRIDE === 1) {
      console.info(`kill sweep: ${ops} calls of a failing apply, ${points / 3} kill points, each recovered by rollback, by apply, and by apply still failing`);
      expect(points / 3).toBe(2 * ops - rejected);
    }
    expect(failures).toEqual([]);
  }, 600_000);

  it('a rollback killed at any point is finished by the next --rollback, with nothing left behind', async () => {
    const begun = async () => {
      const s = await scenario();
      await beginTransaction(s.f.root, s.plan, s.f.env);
      for (const i of [0, 1, 2, 3]) await applyStepAt(s.f.root, s.plan, i, applyOpts(s.f, s.plan));
      return s;
    };
    const s0 = await begun();
    const { ops, rejected } = await stopAt(scopeOf(s0.f), null, () => rollbackPending(s0.f.root, s0.f.env));
    await dropFixture(s0.f);
    expect(ops).toBeGreaterThan(5);
    const failures: string[] = [];
    let points = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [false, true]) {
        if ((2 * n + (after ? 1 : 0)) % Math.max(1, Math.floor(STRIDE / 3)) !== 0) continue;
        const s = await begun();
        const undo = selfReadsAsDead();
        const point = `${after ? 'after' : 'before'} call ${n} of the rollback`;
        try {
          const { stopped } = await stopAt(scopeOf(s.f), { n, after }, () => rollbackPending(s.f.root, s.f.env));
          if (!stopped) continue;
          points += 1; // round 6, row 4: only where the run stopped
          await rollbackPending(s.f.root, s.f.env);
          if (JSON.stringify(await readTree(s.f.root)) !== JSON.stringify(s.original)) failures.push(`${point}: the tree isn't as before`);
          for (const d of await debris(s)) failures.push(`${point}: left ${d}`);
        } catch (e) {
          failures.push(`${point}: ${(e as Error).message}`);
        } finally {
          undo();
          await dropFixture(s.f);
        }
      }
    }
    if (STRIDE === 1) {
      console.info(`kill sweep: ${ops} rollback calls, ${points} rollback kill points`);
      expect(points).toBe(2 * ops - rejected);
    }
    expect(failures).toEqual([]);
  }, 600_000);
});
