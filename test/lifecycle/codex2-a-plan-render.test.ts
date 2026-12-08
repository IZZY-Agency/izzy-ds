// Codex re-check of PR #21, R1-1 (second half): writePlan rendered plan.diff before it took the checkout claim, so it could
// read the files of an apply that was changing them and rolled back before the base check, publishing a valid header over
// a preview of a tree that never stays. The diff must be rendered while the claim is held, after the base is verified.
// renderPlanDiff is wrapped here only to see whether the claim is held when it runs. Every repo and plan is a test input.
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { draft, dropFixture, makeFixture, type Fixture } from './helpers/apply-fixture.js';

const seen = vi.hoisted(() => ({ root: '', claimed: [] as boolean[] }));
vi.mock('../../src/lifecycle/plan/diff.js', async (original) => {
  const real = await original<typeof import('../../src/lifecycle/plan/diff.js')>();
  return {
    ...real,
    renderPlanDiff: async (...args: Parameters<typeof real.renderPlanDiff>) => {
      const claim = path.join(seen.root, '.izzy-ds', 'apply.lock');
      seen.claimed.push(existsSync(claim) && lstatSync(claim).isDirectory());
      return real.renderPlanDiff(...args);
    },
  };
});

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
  seen.root = realpathSync.native(f.root);
  seen.claimed = [];
});
afterEach(async () => {
  await dropFixture(f);
});

describe('plan.diff is rendered under the checkout claim (R1-1)', () => {
  it('renders only once the claim is held', async () => {
    const plan = await finalizePlan(f.root, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]), undefined, f.env);
    await recordPlan(f.root, plan, f.env);
    await writePlan(f.root, plan, f.env);
    expect(seen.claimed).toEqual([true]);
  });
});
