// Issue #223: a manifest that something else changed (a merge, a checkout) while an apply is stopped, or while it runs, is
// never taken into the transaction: the apply ends before it saves anything over it, and a rollback keeps it and names the
// copy from before the apply. What the transaction counts as its own is the manifest it began with, the one it saved, and
// what a run step left. Repos, kit texts and manifest entries are test inputs.
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { TODAY, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

const KIT = '.agents/skills/izzy-ds/SKILL.md';
const OTHER = '.agents/skills/izzy-ds/playbooks/other.md'; // no step of any plan here touches it
const SOURCE = 'templates/x.md';
type Op = (op: string, args: readonly string[]) => boolean;

let f: Fixture;
let undo = () => {};
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead(); // a stopped run's lock reads as a killed run's
});
afterEach(async () => {
  undo();
  await releaseStops();
  await dropFixture(f);
});

const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const text = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const caught = (p: Promise<unknown>): Promise<unknown> => p.then((r) => r, (e: unknown) => e);
const message = (e: unknown) => (e instanceof Error ? e.message : `finished ${JSON.stringify(e)}`);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
/** The open of the temp file that `rel` is written through. */
const opens = (plan: Plan, rel: string): Op => (op, a) => op === 'open' && (a[0] ?? '').endsWith(tempNameFor(plan.digest, 'file', rel));
/** An open of the manifest itself, to read it (never a staged copy). */
const readsManifest: Op = (op, a) => op === 'open' && (a[0] ?? '').endsWith(path.join('.izzy-ds', 'manifest.json')) && !(a[0] ?? '').includes('staging');
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const create: ApplyStep = { kind: 'create', path: KIT, contents: 'new\n', owner: 'kit', source: SOURCE };
const remove: ApplyStep = { kind: 'delete', path: KIT, digest: sha256('old\n'), description: 'retired' };

/** What a merge does: one more entry in the manifest, written whatever lock is held. Returns the merged bytes. */
function merge(): string {
  const now = JSON.parse(text(MANIFEST_PATH) ?? '{"version":1,"kit":"0.0.0","files":{},"blocks":{}}') as { files: object };
  const merged = `${JSON.stringify({ ...now, files: { ...now.files, [OTHER]: { digest: sha256('merged\n'), source: null } } }, null, 2)}\n`;
  writeFileSync(at(MANIFEST_PATH), merged);
  return merged;
}
const hasMerged = async () => OTHER in (await loadManifest(f.root)).files;

// create: the file holds the old bytes, so the plan writes it; delete: the same, and the plan removes it; record: it holds
// the new ones, at the old digest
const KINDS = {
  create: { before: 'old\n', step: create, after: 'new\n', entry: { digest: sha256('new\n'), source: SOURCE } },
  delete: { before: 'old\n', step: remove, after: null, entry: undefined },
  record: { before: 'new\n', step: create, after: 'new\n', entry: { digest: sha256('new\n'), source: SOURCE } },
} as const;
type Kind = keyof typeof KINDS;
const OLD_ENTRY = { digest: sha256('old\n'), source: null };
async function make(kind: Kind, ...more: ApplyStep[]): Promise<Plan> {
  await writeRepoFile(f.root, KIT, KINDS[kind].before);
  await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: OLD_ENTRY }, blocks: {} });
  const plan = await planned(f, draft('update', [KINDS[kind].step, ...more], { packageManager: 'npm' }));
  expect(plan.steps.map((s) => s.kind)).toEqual([kind, ...more.map((s) => s.kind)]);
  return plan;
}
/** Runs the apply and kills it right before it opens `rel`'s temp file (the journal's: the one that ends the apply). */
async function killedBefore(plan: Plan, rel: string): Promise<void> {
  const snapshot = text(MANIFEST_PATH);
  const { stopped } = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => opens(plan, rel)(op, a) && (rel === MANIFEST_PATH || text(MANIFEST_PATH) !== snapshot));
  expect(stopped).toBe(true);
}
/** Runs `run`, and `act` once, right before the first disk call `when` names. */
async function acting(run: () => Promise<unknown>, when: Op, act: () => void): Promise<unknown> {
  let acted = false;
  let result: unknown;
  await stopAt(scope(), null, async () => (result = await caught(run())), (op, a) => {
    if (!acted && when(op, a)) {
      acted = true;
      act();
    }
    return false;
  });
  expect(acted).toBe(true);
  return result;
}
/** The rollback finished: the manifest is `kept`, named with the copy from before the apply, and the kit file is as before. */
async function keepsAndNames(plan: Plan, kind: Kind, kept: string | null, before: string): Promise<void> {
  const said = message(await caught(rollbackPending(f.root, f.env)));
  expect(text(MANIFEST_PATH)).toBe(kept);
  const copy = backupPath(plan.digest, MANIFEST_PATH);
  expect(said).toContain('the rollback finished, but izzy-ds kept');
  expect(said).toContain(`${MANIFEST_PATH}: `);
  expect(said).toContain(`The version from before the apply is ${copy}`);
  expect(text(copy)).toBe(before);
  expect(text(KIT)).toBe(KINDS[kind].before);
  const journal = await loadJournal(f.root);
  expect({ pending: journal.pending, entries: journal.entries }).toEqual({ pending: null, entries: [] });
}

describe.each(['create', 'delete', 'record'] as const)('a manifest merged while an apply is stopped: %s', (kind) => {
  it('stopped before the save, merged, resumed (and stopped again if it saved), rolled back: the merged entry is kept and named', async () => {
    const plan = await make(kind);
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, MANIFEST_PATH);
    const merged = merge();
    let resumed: unknown;
    const again = await stopAt(scope(), { n: 1, after: false }, async () => (resumed = await caught(applyPlan(f.root, applyOpts(f, plan)))), opens(plan, JOURNAL_PATH));
    const left = text(MANIFEST_PATH);
    await keepsAndNames(plan, kind, merged, before);
    // the resume itself: refused before any save
    expect(again.stopped).toBe(false);
    expect(left).toBe(merged);
    expect(resumed).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(`${MANIFEST_PATH} changed while the apply was interrupted`) });
    expect(message(resumed)).toContain('by something else (a merge or a checkout, for example); izzy-ds overwrote nothing in it');
    expect(message(resumed)).toMatch(/apply --rollback, which keeps it as it is, then plan again$/);
  });

  it('stopped after the save, merged, resumed, rolled back: the same', async () => {
    const plan = await make(kind);
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, JOURNAL_PATH);
    const merged = merge();
    const resumed = await caught(applyPlan(f.root, applyOpts(f, plan)));
    expect(resumed).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(MANIFEST_PATH) });
    expect(text(MANIFEST_PATH)).toBe(merged);
    await keepsAndNames(plan, kind, merged, before);
  });

  it.each([MANIFEST_PATH, JOURNAL_PATH])('neighbour: stopped once before %s, merged, rolled back: kept and named', async (rel) => {
    const plan = await make(kind);
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, rel);
    await keepsAndNames(plan, kind, merge(), before);
  });

  it('neighbour: merged, resumed and not stopped again: the merged entry is there', async () => {
    const plan = await make(kind);
    await killedBefore(plan, MANIFEST_PATH);
    merge();
    await caught(applyPlan(f.root, applyOpts(f, plan)));
    expect(await hasMerged()).toBe(true);
  });

  it.each([MANIFEST_PATH, JOURNAL_PATH])('nothing merged, stopped before %s: the resume finishes, from the snapshot or from its own save', async (rel) => {
    const plan = await make(kind);
    await killedBefore(plan, rel);
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    expect((await loadManifest(f.root)).files[KIT]).toEqual(KINDS[kind].entry);
    expect(text(KIT)).toBe(KINDS[kind].after);
  });
});

describe('what a resume takes for the manifest', () => {
  it.each([
    ['deleted', () => rmSync(at(MANIFEST_PATH))],
    ['written again with the same entries in other bytes', () => writeFileSync(at(MANIFEST_PATH), JSON.stringify(JSON.parse(text(MANIFEST_PATH)!)))],
    ['left with merge-conflict markers', () => writeFileSync(at(MANIFEST_PATH), `<<<<<<< HEAD\n${text(MANIFEST_PATH)}=======\n>>>>>>> branch\n`)],
  ])('one %s is refused, no command runs, and --rollback keeps it', async (_name, change) => {
    const plan = await make('create', install);
    const before = text(MANIFEST_PATH)!;
    // stopped before the first step's write
    const { stopped } = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), opens(plan, KIT));
    expect(stopped).toBe(true);
    change();
    const changed = text(MANIFEST_PATH);
    const runner = fakeRunner();
    expect(await caught(applyPlan(f.root, applyOpts(f, plan, { runner: runner.runner })))).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(MANIFEST_PATH) });
    expect(runner.calls).toEqual([]);
    expect(text(KIT)).toBe('old\n');
    await keepsAndNames(plan, 'create', changed, before);
  });

  it('one that came while there was none is refused, and --rollback keeps it', async () => {
    const plan = await planned(f, draft('update', [create]));
    await killedBefore(plan, MANIFEST_PATH);
    const merged = merge();
    expect(await caught(applyPlan(f.root, applyOpts(f, plan)))).toMatchObject({ name: 'PlanError', code: 'stale' });
    expect(message(await caught(rollbackPending(f.root, f.env)))).toContain(`${MANIFEST_PATH}: changed since the apply stopped; izzy-ds kept your version`);
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(text(KIT)).toBeNull();
  });

  it("a command that leaves it alone, however long it runs, trips nothing: the first run and the resume finish", async () => {
    const plan = await make('create', install);
    const { stopped } = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), opens(plan, KIT));
    expect(stopped).toBe(true);
    const { runner, calls } = fakeRunner();
    expect(await applyPlan(f.root, applyOpts(f, plan, { runner }))).toMatchObject({ status: 'applied', ran: [['npm', 'install']] });
    expect(calls).toHaveLength(1);
    const again = await planned(f, draft('update', [{ ...create, contents: 'newer\n' }, install], { packageManager: 'npm' }));
    expect(await applyPlan(f.root, applyOpts(f, again))).toMatchObject({ status: 'applied', ran: [['npm', 'install']] });
    expect((await loadManifest(f.root)).files[KIT]?.digest).toBe(sha256('newer\n'));
  });

  it("a run step's own change of it, recorded when the command ended, is the transaction's: the resume finishes", async () => {
    const plan = await make('create', install);
    const { runner } = fakeRunner(() => (merge(), 0));
    const { stopped } = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner })), opens(plan, MANIFEST_PATH));
    expect(stopped).toBe(true);
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    expect(Object.keys((await loadManifest(f.root)).files).sort()).toEqual([KIT, OTHER].sort());
  });
});

// A writer that ignores the checkout lock, such as git
describe('a manifest merged while the apply runs', () => {
  const ends = async (plan: Plan, run: (act: () => void) => Promise<unknown>, own = false) => {
    const before = text(MANIFEST_PATH)!;
    let merged = '';
    const err = await run(() => {
      merged = merge();
      expect(merged.includes(sha256('new\n'))).toBe(own); // whether the apply had saved its own by then
    });
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(err).toBeInstanceOf(ApplyError);
    expect(message(err)).toContain(`${MANIFEST_PATH} changed while izzy-ds was applying the plan, by something else (a merge or a checkout, for example); izzy-ds overwrote nothing in it`);
    expect(message(err)).toContain('plan again');
    expect(message(err).split('apply --rollback')).toHaveLength(2); // named once
    expect(text(KIT)).toBe('old\n');
    await keepsAndNames(plan, 'create', merged, before);
  };

  it('while a file step writes: the commit refuses it', async () => {
    const plan = await make('create');
    await ends(plan, (act) => acting(() => applyPlan(f.root, applyOpts(f, plan)), opens(plan, KIT), act));
  });

  it('between its read and the rename of its save: it is not overwritten', async () => {
    const plan = await make('create');
    await ends(plan, (act) => acting(() => applyPlan(f.root, applyOpts(f, plan)), opens(plan, MANIFEST_PATH), act));
  });

  it('between the save and the journal: the plan is not journaled as applied', async () => {
    const plan = await make('create');
    // `today` is asked for the journal entry, after the manifest is saved
    await ends(plan, (act) => caught(applyPlan(f.root, applyOpts(f, plan, { today: () => (act(), TODAY) }))), true);
  });

  it("while the journal's own temp file is written: the same", async () => {
    const plan = await make('create');
    const saved: Op = (op, a) => opens(plan, JOURNAL_PATH)(op, a) && text(MANIFEST_PATH)!.includes(sha256('new\n'));
    await ends(plan, (act) => acting(() => applyPlan(f.root, applyOpts(f, plan)), saved, act), true);
  });

  it("between a remove's save and its journal: the merged manifest is not deleted with the kit's", async () => {
    await writeRepoFile(f.root, KIT, 'old\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: OLD_ENTRY }, blocks: {} });
    const before = text(MANIFEST_PATH)!;
    const plan = await planned(f, draft('remove', [remove]));
    let merged = '';
    const err = await caught(applyPlan(f.root, applyOpts(f, plan, { consented: true, today: () => ((merged = merge()), TODAY) })));
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(err).toBeInstanceOf(ApplyError);
    await keepsAndNames(plan, 'delete', merged, before);
  });
});

describe('a manifest merged while a rollback restores it', () => {
  it('between its read and the rename: kept and named', async () => {
    const plan = await make('create');
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, JOURNAL_PATH);
    let merged = '';
    const said = message(await acting(() => rollbackPending(f.root, f.env), opens(plan, MANIFEST_PATH), () => void (merged = merge())));
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(said).toContain(`${MANIFEST_PATH}: `);
    expect(said).toContain(`The version from before the apply is ${backupPath(plan.digest, MANIFEST_PATH)}`);
    expect(text(backupPath(plan.digest, MANIFEST_PATH))).toBe(before);
    expect(text(KIT)).toBe('old\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it("the record of an older izzy-ds, which lists no state the apply left it in: a changed one is kept and named", async () => {
    const plan = await make('create');
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, JOURNAL_PATH);
    const merged = merge();
    const file = pendingRecordPath(f.env);
    const records = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { results?: unknown; byStep?: unknown }> };
    for (const t of Object.values(records.transactions)) {
      delete t.results;
      delete t.byStep;
    }
    writeFileSync(file, JSON.stringify(records));
    await keepsAndNames(plan, 'create', merged, before);
  });

  it('one the apply had created is looked at again before it is deleted: kept and named', async () => {
    const plan = await planned(f, draft('update', [create]));
    await killedBefore(plan, JOURNAL_PATH);
    let merged = '';
    let reads = 0;
    const second: Op = (op, a) => readsManifest(op, a) && ++reads === 2;
    const said = message(await acting(() => rollbackPending(f.root, f.env), second, () => void (merged = merge())));
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(said).toContain(`${MANIFEST_PATH}: `);
    expect(text(KIT)).toBeNull();
  });
});

// The two sweeps of the rule. Every point of the small apply is taken by default too. Skipped on Windows, as the kill sweep
// is (a run stopped right after `open` keeps its file open); the tests above run there.
describe.skipIf(process.platform === 'win32')('at every disk call of an apply', () => {
  const LIMIT = 10 * 60_000;
  const fresh = async () => {
    await dropFixture(f);
    f = await makeFixture();
    return make('create', install);
  };

  it('a manifest merged right before the call, the apply going on: the merged entry is lost at no call but the renames that replace the manifest', { timeout: LIMIT }, async () => {
    const plan = await make('create', install);
    const { ops } = await stopAt(scope(), null, () => applyPlan(f.root, applyOpts(f, plan)));
    expect(ops).toBeGreaterThan(20);
    const lost: string[] = [];
    let ended = 0;
    for (let n = 1; n <= ops; n++) {
      const p = await fresh();
      let calls = 0;
      let call = '';
      const err = await acting(() => applyPlan(f.root, applyOpts(f, p)), (op, a) => ((call = `${op} ${path.basename(a.at(-1) ?? '')}`), ++calls === n), merge);
      if (err instanceof Error) {
        ended += 1;
        expect(await hasMerged(), `ended by call ${n}, ${call}`).toBe(true);
        await caught(rollbackPending(f.root, f.env));
        expect(text(KIT), `rolled back after call ${n}`).toBe('old\n');
      } else expect(text(KIT), `applied over call ${n}`).toBe('new\n');
      expect((await loadJournal(f.root)).pending, `call ${n}`).toBeNull();
      if (!(await hasMerged())) lost.push(String(n));
    }
    expect(ended).toBeGreaterThan(5);
    // the open window: the one rename of the save, after its check
    expect(lost).toHaveLength(1);
    const p = await fresh();
    let calls = 0;
    let at = '';
    await stopAt(scope(), null, () => applyPlan(f.root, applyOpts(f, p)), (op, a) => (++calls === Number(lost[0]) && (at = `${op} ${a.at(-1)!}`), false));
    expect(at).toBe(`rename ${path.join(realpathSync.native(f.root), '.izzy-ds', 'manifest.json')}`);
  });

  it('killed before or after the call, merged, applied again, rolled back: the merged entry is there, whatever was applied', { timeout: LIMIT }, async () => {
    const plan = await make('create', install);
    const { ops } = await stopAt(scope(), null, () => applyPlan(f.root, applyOpts(f, plan)));
    let refused = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [false, true]) {
        const p = await fresh();
        const point = `${after ? 'after' : 'before'} call ${n}`;
        if (!(await stopAt(scope(), { n, after }, () => applyPlan(f.root, applyOpts(f, p)))).stopped) continue;
        merge();
        const again = await caught(applyPlan(f.root, applyOpts(f, p)));
        expect(await hasMerged(), `${point}, applied again`).toBe(true);
        const said = message(await caught(rollbackPending(f.root, f.env)));
        expect(await hasMerged(), `${point}, rolled back`).toBe(true);
        if (message(again).includes(`${MANIFEST_PATH} changed while the apply was interrupted`)) {
          refused += 1;
          expect(said, point).toContain(`${MANIFEST_PATH}: changed since the apply stopped; izzy-ds kept your version`);
        }
        expect((await loadJournal(f.root)).pending, point).toBeNull();
      }
    }
    expect(refused).toBeGreaterThan(10);
  });
});
