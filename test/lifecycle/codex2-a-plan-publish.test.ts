// Codex re-check of PR #21, group a: plan publication (writePlan) and the pair check of an unprompted apply
// (assertDiffOfPlan). R1-1: a plan.diff cut short or edited below an intact header passed; R1-3: a `.izzy-ds` linked to
// another folder of the checkout published with no claim; R1-5: an apply that stopped after its record and staging, before
// its journal save, was published over; R4-4: the refusals printed the root-relative command and a bare planning command;
// R4-17: nothing showed that a second planner can't publish while the first is between its two writes. Every repo, plan,
// record and file below is a test input.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { printedCli } from '../../src/lifecycle/package.js';
import { assertDiffOfPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await releaseStops();
  await dropFixture(f);
});
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => readFileSync(at(rel), 'utf8');
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const otherEnv = () => ({ XDG_CONFIG_HOME: path.join(f.home, 'other') });
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/a.md', contents: 'one\ntwo\nthree\n', owner: 'project' };
const createB: ApplyStep = { kind: 'create', path: 'docs/b.md', contents: 'b\n', owner: 'project' };
// finalizePlan and recordPlan: a planning run up to its publication
async function made(d: ReturnType<typeof draft>, env = f.env): Promise<Plan> {
  const plan = await finalizePlan(f.root, d, undefined, env);
  await recordPlan(f.root, plan, env);
  return plan;
}

describe('an unprompted apply needs the whole diff of its plan (R1-1)', () => {
  it('refuses a plan.diff cut down to its header, or edited below it, and accepts the one writePlan wrote', async () => {
    const plan = await made(draft('init', [createA]));
    await writePlan(f.root, plan, f.env);
    const whole = read(PLAN_DIFF_PATH);
    await expect(assertDiffOfPlan(f.root, plan)).resolves.toBeUndefined();
    const header = whole.slice(0, whole.indexOf('\n') + 1);
    writeFileSync(at(PLAN_DIFF_PATH), header);
    await expect(assertDiffOfPlan(f.root, plan)).rejects.toThrow(/doesn't show what .*plan\.json.* changes: it was edited or cut short/);
    writeFileSync(at(PLAN_DIFF_PATH), whole.replace('+two\n', ''));
    await expect(assertDiffOfPlan(f.root, plan)).rejects.toMatchObject({ code: 'stale' });
    writeFileSync(at(PLAN_DIFF_PATH), whole);
    await expect(assertDiffOfPlan(f.root, plan)).resolves.toBeUndefined();
  });
});

describe('a plan is published only into a real .izzy-ds (R1-3)', () => {
  it.skipIf(process.platform === 'win32')('refuses a .izzy-ds linked to another folder of the checkout, writing nothing through it', async () => {
    const plan = await made(draft('init', [createA]));
    mkdirSync(at('elsewhere'), { recursive: true });
    if (existsSync(at('.izzy-ds'))) renameSync(at('.izzy-ds'), at('elsewhere/state'));
    else mkdirSync(at('elsewhere/state'));
    symlinkSync('elsewhere/state', at('.izzy-ds'));
    await expect(writePlan(f.root, plan, f.env)).rejects.toThrow(/^\.izzy-ds is a link to .*; izzy-ds writes \.izzy-ds\/plan\.json and \.izzy-ds\/plan\.diff only into a real \.izzy-ds folder/);
    await expect(writePlan(f.root, plan)).rejects.toThrow(/only into a real \.izzy-ds folder/);
    expect(existsSync(at('elsewhere/state/plan.json'))).toBe(false);
    expect(existsSync(at('elsewhere/state/plan.diff'))).toBe(false);
  });
});

describe('a publication checks what is pending under the claim (R1-5)', () => {
  let undo: () => void;
  beforeEach(() => {
    undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
  });
  afterEach(() => undo());

  it('refuses to publish over an apply that stopped after its record, before its journal save; the old pair stays', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const a = await planned(f, draft('init', [editX]));
    const pair = [read(PLAN_PATH), read(PLAN_DIFF_PATH)];
    const b = await made(draft('init', [createB])); // finalized before the apply began
    const recordSaved = (op: string, args: readonly string[]) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}izzy-ds${path.sep}pending.json`);
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, a)), recordSaved)).stopped).toBe(true);
    await expect(writePlan(f.root, b, f.env)).rejects.toThrow(new RegExp(`the apply ${a.digest} stopped before it finished; run .* apply --rollback`));
    expect([read(PLAN_PATH), read(PLAN_DIFF_PATH)]).toEqual(pair);
  });
});

describe('a second planner never publishes while the first is between its writes (R4-17)', () => {
  it('refuses the second planner, whatever its per-user folder, while the first holds the claim', async () => {
    const a = await made(draft('init', [createA]));
    const b = await made(draft('init', [createB]), otherEnv());
    // the first writer stops for good right after plan.json is renamed into place, still holding the claim
    const planRenamed = (op: string, args: readonly string[]) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}.izzy-ds${path.sep}plan.json`);
    expect((await stopAt(scope(), { n: 1, after: true }, () => writePlan(f.root, a, f.env), planRenamed)).stopped).toBe(true);
    expect(JSON.parse(read(PLAN_PATH)).digest).toBe(a.digest);
    await expect(writePlan(f.root, b, otherEnv())).rejects.toMatchObject({ code: 'locked' });
    expect(JSON.parse(read(PLAN_PATH)).digest).toBe(a.digest);
    expect(existsSync(at(PLAN_DIFF_PATH)) ? read(PLAN_DIFF_PATH) : '').not.toContain(b.digest);
  });
});

describe('the refusals name the command as the reader runs it (R4-4)', () => {
  it('from another folder: --root, and the planning command to give the same options again', async () => {
    const plan = await made(draft('init', [createA])); // never published: plan.diff is missing
    const elsewhere = realpathSync.native(f.home);
    const printed = await printedCli(f.root, plan.packageDir, undefined, elsewhere);
    expect(printed).toContain('--root');
    await expect(assertDiffOfPlan(f.root, plan, undefined, elsewhere)).rejects.toThrow(`run ${printed} init again, with the options it was run with, and read the ${PLAN_DIFF_PATH} it writes`);
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const based = await made(draft('init', [editX]));
    await writeRepoFile(f.root, 'docs/x.md', 'changed by the team (test input)\n');
    await expect(writePlan(f.root, based, f.env, { cwd: elsewhere })).rejects.toThrow(`docs/x.md changed while it was planned; run ${await printedCli(f.root, based.packageDir, undefined, elsewhere)} init again, with the options it was run with`);
  });
});
