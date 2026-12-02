import { chmod, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { kitVersion } from '../../src/lifecycle/package.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { applyConfirmation, assertConfirmedPlan, assertPlanMadeHere, recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { blockKey } from '../../src/lifecycle/plan/manifest.js';
import { planDigest, readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan, PlanDraft } from '../../src/lifecycle/plan/types.js';
import { ensureUserStateDir, planRecordPath } from '../../src/lifecycle/user-dir.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { installKit } from './helpers/install-kit.js';
import { printShell, printedWord } from '../../src/lifecycle/shell.js';
import { cliAt } from './helpers/printed.js';

// The project's own launcher at the root as printedCli prints it for this platform's shell (CI on d9bb97e, Windows: the
// PowerShell form, `.\node_modules\.bin\izzy-ds.cmd`, the launcher npm writes there; a POSIX shell gets the plain path).
const LOCAL_LAUNCHER = printShell() === 'powershell' ? '.\\node_modules\\.bin\\izzy-ds.cmd' : './node_modules/.bin/izzy-ds';

// Round 8, R7-4: plan.json is repo content, so consent and authorship are recorded per user, outside the repo.
// Every repo, plan and block below is a test input.
describe('round 8: per-user plan record and apply-time consent (R7-4)', () => {
  let root = '';
  let home = '';
  let env: NodeJS.ProcessEnv = {};
  beforeEach(async () => {
    root = await makeRepo({});
    home = tempDir('izzy-ds-user-');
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
    // one record file per repo (round 9, M-4)
    const recordPath = planRecordPath(await realpath(root), env);
    expect(path.dirname(recordPath)).toBe(path.join(home, 'config', 'izzy-ds'));
    expect(path.basename(recordPath)).toMatch(/^plans-[0-9a-f]{64}\.json$/);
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
    await recordPlan(root, unmarked, env); // applyConfirmation verifies the plan first (round 9, M-5)
    expect(await applyConfirmation(root, unmarked, { isTTY: false, yes: false }, env)).toEqual({
      kind: 'refuse',
      exitCode: 2,
      message: `izzy-ds update would replace edited text in AGENTS.md; review the diff and re-run with --yes: ${cliAt(root)} apply --yes --plan ${printedWord(unmarked.digest)}`,
    });
    // fix 2b, ruling 5: the command is cliCommand's, the local install once it is at the running version
    installKit(root, kitVersion()); // test input
    expect(await applyConfirmation(root, unmarked, { isTTY: false, yes: false }, env)).toMatchObject({
      message: `izzy-ds update would replace edited text in AGENTS.md; review the diff and re-run with --yes: ${LOCAL_LAUNCHER} apply --yes --plan ${printedWord(unmarked.digest)}`,
    });
    expect(await applyConfirmation(root, unmarked, { isTTY: true, yes: false }, env)).toMatchObject({ kind: 'ask', answer: 'update' });
    expect(await applyConfirmation(root, unmarked, { isTTY: false, yes: true }, env)).toEqual({ kind: 'none' });
    // the kit's own text on disk: nothing to ask
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', BLOCK));
    const clean = await finalizePlan(root, draft());
    await recordPlan(root, clean, env);
    expect(await applyConfirmation(root, clean, { isTTY: false, yes: false }, env)).toEqual({ kind: 'none' });
  });

  it("needs no consent for a block that already holds the step's own text: a resumed apply replaces nothing (Task 3)", async () => {
    // a fresh block: init planned it with no markers on disk, so the step carries no `expect`
    await writeRepoFile(root, 'AGENTS.md', '# Team\n');
    const plan = await finalizePlan(root, draft({ command: 'init', kitBlocks: undefined }));
    expect(plan.steps[0]).not.toHaveProperty('expect');
    await recordPlan(root, plan, env);
    // an apply wrote the block, then was killed before the journal recorded it
    const step = plan.steps[0] as Extract<Plan['steps'][number], { kind: 'managed-block' }>;
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', step.block));
    expect(await applyConfirmation(root, plan, { isTTY: false, yes: false }, env)).toEqual({ kind: 'none' });
    // any other text inside the markers still asks
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Never deploy from an agent.'));
    expect(await applyConfirmation(root, plan, { isTTY: false, yes: false }, env)).toMatchObject({ kind: 'refuse' });
  });
});

describe('round 9: the record file, concurrent runs, and a forged plan (M-1, M-4, M-5)', () => {
  let home = '';
  let env: NodeJS.ProcessEnv = {};
  const roots: string[] = [];
  beforeEach(async () => {
    home = tempDir('izzy-ds-user-');
    env = { XDG_CONFIG_HOME: path.join(home, 'config') };
  });
  afterEach(async () => {
    for (const r of roots.splice(0)) await removeRepo(r);
    await rm(home, { recursive: true, force: true });
  });
  const repo = async () => {
    const r = await makeRepo({});
    roots.push(r);
    return r;
  };
  // A plan as a planning run would write it (test input; finalizePlan would add nothing here).
  const plan = (n: number): Plan => {
    const body = { version: 1, command: 'init', phase: 'p', kitVersion: '0.0.0', createdAt: `2026-10-${String(n).padStart(2, '0')}`, packageManager: null, packageDir: '.', steps: [], conflicts: [], hooks: [], notes: [], next: [], base: {} } as Omit<Plan, 'digest'>;
    return { ...body, digest: planDigest(body) };
  };

  it.skipIf(process.platform === 'win32')('M-1: a record file that is group- or world-writable, a symlink or a folder vouches for nothing', async () => {
    const root = await repo();
    await recordPlan(root, plan(1), env);
    const file = planRecordPath(await realpath(root), env);
    await chmod(file, 0o666);
    await expect(assertPlanMadeHere(root, plan(1), env)).rejects.toMatchObject({ code: 'user-dir', message: expect.stringMatching(/is writable by group or others; delete it and re-run$/) });
    await rm(file);
    await writeFile(path.join(home, 'elsewhere.json'), '{}');
    await symlink(path.join(home, 'elsewhere.json'), file);
    await expect(assertPlanMadeHere(root, plan(1), env)).rejects.toMatchObject({ code: 'user-dir', message: expect.stringMatching(/is a symbolic link; delete it and re-run$/) });
    await rm(file);
    await mkdir(file);
    await expect(assertPlanMadeHere(root, plan(1), env)).rejects.toMatchObject({ code: 'user-dir', message: expect.stringMatching(/is not a regular file; delete it and re-run$/) });
    await expect(recordPlan(root, plan(2), env)).rejects.toMatchObject({ code: 'user-dir' });
  });

  it('M-4: concurrent planning runs lose no record: 8 in one repo, and 4 repos at once', async () => {
    const root = await repo();
    const eight = Array.from({ length: 8 }, (_, i) => plan(i + 1));
    await Promise.all(eight.map((p) => recordPlan(root, p, env)));
    for (const p of eight) await expect(assertPlanMadeHere(root, p, env)).resolves.toBeUndefined();
    const four = await Promise.all([1, 2, 3, 4].map(() => repo()));
    await Promise.all(four.map((r, i) => recordPlan(r, plan(20 + i), env)));
    for (const [i, r] of four.entries()) await expect(assertPlanMadeHere(r, plan(20 + i), env)).resolves.toBeUndefined();
  });

  it('M-5: applyConfirmation verifies the plan first, so a forged plan is tampered, not none', async () => {
    const root = await repo();
    await ensureUserStateDir(env);
    await expect(applyConfirmation(root, plan(3), { isTTY: false, yes: true }, env)).rejects.toMatchObject({ code: 'tampered' });
  });
});
