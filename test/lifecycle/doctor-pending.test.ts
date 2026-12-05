// `izzy-ds doctor`'s kit area reads what is pending the way the apply engine's planners do (review 1 D04): the journal,
// the per-user record and the staging folders, through the engine's own read-only classification. Every repo, plan and
// interrupted apply below is a test input, made by the apply fixture.
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { runCheck } from '../../src/check/run.js';
import { runDoctor } from '../../src/lifecycle/doctor.js';
import { applyPlan, assertMayPlan } from '../../src/lifecycle/plan/apply.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
});
afterEach(async () => {
  undo();
  await releaseStops();
  await dropFixture(f);
});
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const noCheck = (async () => {
  throw new Error('the check is not under test here');
}) as typeof runCheck;
const kitItems = async (env: NodeJS.ProcessEnv) =>
  (await runDoctor(f.root, { rendered: false, offline: true }, { runCheck: noCheck, adapters: [], env })).filter((i) => i.area === 'kit' && !i.message.startsWith('no izzy-ds manifest')); // the fixture sets no kit up
// the planner's own refusal, with its command reduced to `<cli>` (doctor stores its own command form)
const refusal = async (env: NodeJS.ProcessEnv) => (await assertMayPlan(f.root, env).then(() => null, (e: Error) => e.message));
const tail = (m: string | null) => m?.replace(/^.*?(apply --rollback.*)$/s, '$1');

describe('doctor: an unfinished apply, as the planners see it', () => {
  it('an apply stopped after its per-user record, before the journal names it pending: a problem with the way out the planner names', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const a = await planned(f, draft('init', [editX]));
    const recordSaved = (op: string, args: readonly string[]) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}izzy-ds${path.sep}pending.json`);
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, a)), recordSaved)).stopped).toBe(true);
    const items = await kitItems(f.env);
    const want = await refusal(f.env);
    expect(want).toMatch(new RegExp(`the apply ${a.digest} stopped before it finished`));
    expect(items.filter((i) => i.status === 'problem').map((i) => i.message)).toEqual([expect.stringContaining(`the apply ${a.digest} stopped before it finished; run `)]);
    expect(tail(items.find((i) => i.status === 'problem')!.message)).toBe(tail(want));
  });

  it("another owner's transaction (a per-user folder that isn't this run's) gives the planner's refusal, not a bare --rollback", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const a = await planned(f, draft('init', [editX]));
    const journalSaved = (op: string, args: readonly string[]) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}journal.json`);
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, a)), journalSaved)).stopped).toBe(true);
    const other = { XDG_CONFIG_HOME: path.join(f.home, 'other') };
    const want = await refusal(other);
    expect(want).not.toBeNull();
    const problems = (await kitItems(other)).filter((i) => i.status === 'problem').map((i) => i.message);
    expect(problems).toHaveLength(1);
    expect(problems[0]).not.toMatch(/^an izzy-ds apply didn't finish/);
    expect(problems[0]!.slice(0, 60)).toBe(want!.slice(0, 60));
  });
});
