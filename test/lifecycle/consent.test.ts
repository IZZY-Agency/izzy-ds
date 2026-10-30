import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { applyConfirmation, assertConfirmedPlan, assertPlanMadeHere, recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { blockKey } from '../../src/lifecycle/plan/manifest.js';
import { planDigest, readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan, PlanDraft } from '../../src/lifecycle/plan/types.js';
import { planRecordPath } from '../../src/lifecycle/user-dir.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';

// Round 8, R7-4: plan.json is repo content, so consent and authorship are recorded per user, outside the repo.
// Every repo, plan and block below is a test input.
describe('round 8: per-user plan record and apply-time consent (R7-4)', () => {
  let root = '';
  let home = '';
  let env: NodeJS.ProcessEnv = {};
  beforeEach(async () => {
    root = await makeRepo({});
    home = await mkdtemp(path.join(tmpdir(), 'izzy-ds-user-'));
    env = { XDG_CONFIG_HOME: path.join(home, 'config') }; // not created yet: recordPlan makes it
  });
  afterEach(async () => {
    await removeRepo(root);
    await rm(home, { recursive: true, force: true });
  });
  const BLOCK = '## Design system: izzy-ds\n\nRead PRODUCT.md first.';
  const key = blockKey('AGENTS.md', 'izzy-ds');
  const draft = (over: Partial<PlanDraft> = {}): PlanDraft => ({
    command: 'update',
    phase: 'test',
    createdAt: '2026-10-30',
    steps: [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: `${BLOCK}\nAnd DESIGN.md.` }],
    kitBlocks: { [key]: BLOCK },
    ...over,
  });
  const reDigest = (plan: Plan): Plan => {
    const { digest: _digest, ...body } = plan;
    return { ...body, digest: planDigest(body) };
  };

  it('refuses a plan.json this user never planned: a planted one', async () => {
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', BLOCK));
    const plan = await finalizePlan(root, draft());
    await writePlan(root, plan); // committed to the repo, never recorded here
    await expect(assertPlanMadeHere(root, await readPlan(root), env)).rejects.toMatchObject({
      code: 'tampered',
      message: 'plan.json was not made by izzy-ds on this machine; re-run the command',
    });
    await recordPlan(root, plan, env);
    expect(planRecordPath(env)).toBe(path.join(home, 'config', 'izzy-ds', 'plans.json'));
    await expect(assertPlanMadeHere(root, await readPlan(root), env)).resolves.toBeUndefined();
    // the record is per repo: another repo's plan with the same digest isn't vouched for
    const other = await makeRepo({});
    try {
      await expect(assertPlanMadeHere(other, plan, env)).rejects.toMatchObject({ code: 'tampered' });
    } finally {
      await removeRepo(other);
    }
  });

  it('refuses an edited plan whose digest was recomputed: the consent mark dropped', async () => {
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Never deploy from an agent.'));
    const plan = await finalizePlan(root, draft());
    expect(plan.steps[0]).toMatchObject({ confirm: 'needs-confirmation' });
    await recordPlan(root, plan, env);
    const edited = reDigest({ ...plan, steps: plan.steps.map((s) => ({ ...s, confirm: undefined }) as Plan['steps'][number]) });
    await writePlan(root, edited);
    await expect(assertPlanMadeHere(root, await readPlan(root), env)).rejects.toMatchObject({ code: 'tampered' });
  });

  it('refuses a plan swapped after the developer confirmed another', async () => {
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Never deploy from an agent.'));
    const confirmed = await finalizePlan(root, draft());
    const swapped = await finalizePlan(root, draft({ createdAt: '2026-10-31' }));
    await recordPlan(root, confirmed, env);
    await recordPlan(root, swapped, env); // both made here: authorship alone doesn't catch the swap
    expect(() => assertConfirmedPlan(confirmed, confirmed.digest)).not.toThrow();
    expect(() => assertConfirmedPlan(swapped, confirmed.digest)).toThrow(expect.objectContaining({ code: 'tampered', message: 'plan.json changed after it was confirmed; re-run the command' }));
  });

  it('re-derives the mark at apply time from the disk: a protected kit block whose content is not the expected text asks', async () => {
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Never deploy from an agent.'));
    const plan = await finalizePlan(root, draft());
    // a plan without the mark (as an edit would leave it) still asks, because the disk says so
    const unmarked = reDigest({ ...plan, steps: plan.steps.map((s) => ({ ...s, confirm: undefined }) as Plan['steps'][number]) });
    expect(await applyConfirmation(root, unmarked, { isTTY: false, yes: false })).toEqual({
      kind: 'refuse',
      exitCode: 2,
      message: 'izzy-ds update would replace edited text in AGENTS.md; review the diff and re-run with --yes',
    });
    expect(await applyConfirmation(root, unmarked, { isTTY: true, yes: false })).toMatchObject({ kind: 'ask', answer: 'update' });
    expect(await applyConfirmation(root, unmarked, { isTTY: false, yes: true })).toEqual({ kind: 'none' });
    // the kit's own text on disk: nothing to ask
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', BLOCK));
    const clean = await finalizePlan(root, draft());
    expect(await applyConfirmation(root, clean, { isTTY: false, yes: false })).toEqual({ kind: 'none' });
  });
});
