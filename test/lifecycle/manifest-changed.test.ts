// Issue #223: a manifest that something else changed (a merge, a checkout) while an apply is stopped, or while it runs, is
// never taken into the transaction: the apply ends before it saves anything over it, and a rollback keeps it and names the
// copy from before the apply. What the transaction counts as its own is the manifest it began with, the one it saved, and
// what a run step left. Repos, kit texts and manifest entries are test inputs.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, promises, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, adoptPending, applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { limit } from '../helpers/limits.js';
import { writeRepoFile } from '../support/repo.js';
import { TODAY, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';

const KIT = '.agents/skills/izzy-ds/SKILL.md';
const OTHER = '.agents/skills/izzy-ds/playbooks/other.md'; // no step of any plan here touches it
const SOURCE = 'templates/x.md';
const SLOW = limit(60_000); // up to three applies a test: 5 s is short on a loaded machine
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
/** The stopped apply's record as an older izzy-ds wrote it: no list of the states the apply left a path in. */
function asOlderRecord(): void {
  const file = pendingRecordPath(f.env);
  const records = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { results?: unknown; byStep?: unknown }> };
  const all = Object.values(records.transactions);
  expect(all).toHaveLength(1);
  for (const t of all) {
    delete t.results;
    delete t.byStep;
  }
  writeFileSync(file, JSON.stringify(records));
}
/** This repo's per-user record, if one is left. */
function recordLeft(): { kept?: unknown } | undefined {
  const file = pendingRecordPath(f.env);
  return existsSync(file) ? Object.values((JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { kept?: unknown }> }).transactions)[0] : undefined;
}
/** Nothing of a transaction is left: no pending, no record of this repo's, no lock, no staging folder not marked kept. */
async function nothingLeft(point = ''): Promise<void> {
  expect((await loadJournal(f.root)).pending, point).toBeNull();
  const file = pendingRecordPath(f.env);
  const records = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { transactions: object }).transactions : {};
  expect(records, point).toEqual({});
  const names = [f.home, at('.izzy-ds')].flatMap((d) => (existsSync(d) ? readdirSync(d, { recursive: true, encoding: 'utf8' }) : []));
  // a staging folder marked kept is the team's to delete whole, a stopped write's temp file in it included
  expect(names.filter((n) => !n.startsWith('staging')).filter((n) => n.includes('.lock') || path.basename(n).startsWith('.izzy-tmp-')), point).toEqual([]);
  const staging = at('.izzy-ds/staging');
  const unmarked = existsSync(staging) ? readdirSync(staging).filter((id) => !existsSync(at(backupPath(`sha256:${id}`, '.izzy-ds/kept.txt')))) : [];
  expect(unmarked, point).toEqual([]);
}
/** `act` right before the n-th look (lstat) at the manifest's path while `run` runs; null only counts: `count` is the looks before its delete. */
async function looks(n: number | null, act: () => void, run: () => Promise<unknown> = () => rollbackPending(f.root, f.env)): Promise<{ count: number; said: string }> {
  const real = promises.lstat;
  let count = 0;
  let beforeUnlink = 0;
  const unlink = promises.unlink;
  const isIt = (p: unknown) => typeof p === 'string' && p.endsWith(path.join('.izzy-ds', 'manifest.json')) && !p.includes('staging');
  Object.assign(promises, {
    lstat: async (...a: Parameters<typeof real>) => {
      if (isIt(a[0]) && ++count === n) act();
      return real(...a);
    },
    unlink: async (p: string) => {
      if (isIt(p)) beforeUnlink = count;
      return unlink(p);
    },
  });
  syncBuiltinESMExports();
  try {
    const said = message(await caught(run()));
    return { count: beforeUnlink, said };
  } finally {
    Object.assign(promises, { lstat: real, unlink });
    syncBuiltinESMExports();
  }
}
/** The rollback finished: the manifest is `kept`, named with the copy from before the apply, and the kit file is as before. */
async function keepsAndNames(plan: Plan, kind: Kind, kept: string | null, before: string, run: () => Promise<unknown> = () => rollbackPending(f.root, f.env), point = ''): Promise<void> {
  const said = message(await caught(run()));
  expect(text(MANIFEST_PATH)).toBe(kept);
  const copy = backupPath(plan.digest, MANIFEST_PATH);
  expect(said).toContain('izzy-ds kept');
  expect(said).toContain(`${MANIFEST_PATH}: `);
  expect(said).toContain(`The version from before the apply is ${copy}`);
  expect(text(copy)).toBe(before);
  expect(text(KIT)).toBe(KINDS[kind].before);
  expect((await loadJournal(f.root)).entries, point).toEqual([]);
  await nothingLeft(point);
}

describe.each(['create', 'delete', 'record'] as const)('a manifest merged while an apply is stopped: %s', { timeout: SLOW }, (kind) => {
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

describe('what a resume takes for the manifest', { timeout: SLOW }, () => {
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
    expect(message(await caught(rollbackPending(f.root, f.env)))).toContain(
      `${MANIFEST_PATH}: changed since the apply stopped; izzy-ds kept your version (there was no manifest when the apply began, so there is no copy from before it)`,
    );
    expect(text(MANIFEST_PATH)).toBe(merged);
    await nothingLeft();
    expect(text(KIT)).toBeNull();
  });

  it.each([true, false])("the record of an older izzy-ds vouches for the manifest the apply began with, and for no other (merged: %s)", async (changed) => {
    const plan = await make('create');
    await killedBefore(plan, MANIFEST_PATH);
    asOlderRecord();
    const merged = changed ? merge() : null;
    const resumed = await caught(applyPlan(f.root, applyOpts(f, plan)));
    if (merged === null) expect(resumed).toMatchObject({ status: 'applied' });
    else {
      expect(resumed).toMatchObject({ name: 'PlanError', code: 'stale', message: expect.stringContaining(`${MANIFEST_PATH} changed while the apply was interrupted`) });
      expect(text(MANIFEST_PATH)).toBe(merged);
    }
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

  // An install runs the team's own scripts, which may write it (known limit 4: a merge meanwhile counts as the command's)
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
describe('a manifest merged while the apply runs', { timeout: SLOW }, () => {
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

// Every comparison goes through the contained read, which refuses anything but a regular file before it opens it: a FIFO
// put in the manifest's place (nobody writes to it) must end the apply, never hang it.
describe.skipIf(process.platform === 'win32')("a FIFO in the manifest's place while the apply runs", { timeout: SLOW }, () => {
  const fifo = () => {
    rmSync(at(MANIFEST_PATH));
    execFileSync('mkfifo', [at(MANIFEST_PATH)]);
  };
  const saved = () => lstatSync(at(MANIFEST_PATH)).isFile() && text(MANIFEST_PATH)!.includes(sha256('new\n'));
  it.each([
    ['before the commit reads it', (plan: Plan): Op => opens(plan, KIT)],
    ['before its save', (plan: Plan): Op => opens(plan, MANIFEST_PATH)],
    ['before the journal', (plan: Plan): Op => (op, a) => opens(plan, JOURNAL_PATH)(op, a) && saved()],
  ])('%s: the apply ends, the FIFO stays, and with the manifest back --rollback finishes', async (_name, when) => {
    const plan = await make('create');
    const before = text(MANIFEST_PATH)!;
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan)), when(plan), fifo);
    expect(err).toBeInstanceOf(ApplyError);
    expect(message(err)).toContain(MANIFEST_PATH);
    expect(lstatSync(at(MANIFEST_PATH)).isFIFO()).toBe(true);
    expect((await loadJournal(f.root)).pending).not.toBeNull();
    rmSync(at(MANIFEST_PATH));
    writeFileSync(at(MANIFEST_PATH), before);
    await rollbackPending(f.root, f.env);
    expect([text(KIT), text(MANIFEST_PATH)]).toEqual(['old\n', before]);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')("a FIFO in the manifest's place while an apply is stopped", { timeout: SLOW }, () => {
  it.each([true, false])('both commands refuse and say how to go on (there was a manifest: %s); the FIFO only removed, one --rollback finishes', async (was) => {
    const plan = was ? await make('create') : await planned(f, draft('update', [create]));
    const before = text(MANIFEST_PATH);
    await killedBefore(plan, JOURNAL_PATH);
    rmSync(at(MANIFEST_PATH));
    execFileSync('mkfifo', [at(MANIFEST_PATH)]);
    // a copy is promised only when the apply staged one
    const promise = was ? ', which names the copy from before a stopped apply' : '';
    for (const attempt of [() => applyPlan(f.root, applyOpts(f, plan)), () => rollbackPending(f.root, f.env)]) {
      const err = await caught(attempt());
      expect(err).toMatchObject({ name: 'PlanError', code: 'ownership' });
      expect(message(err)).toBe(`${MANIFEST_PATH} is not a regular file; restore it, then run ${cliAt(f.root)} apply --rollback; if you can't restore it, remove it and run the same command${promise}`);
    }
    rmSync(at(MANIFEST_PATH));
    if (was) return keepsAndNames(plan, 'create', null, before!);
    await rollbackPending(f.root, f.env);
    expect([text(KIT), text(MANIFEST_PATH)]).toEqual([null, null]);
    await nothingLeft();
  });
});

describe('a remove stopped after its journal was saved, then a changed manifest', { timeout: SLOW }, () => {
  it('nothing is swept, both commands say how to go on, and the way out finishes the remove', async () => {
    await writeRepoFile(f.root, KIT, 'old\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: OLD_ENTRY }, blocks: {} });
    const before = text(MANIFEST_PATH)!;
    const plan = await planned(f, draft('remove', [remove]));
    const opts = () => applyOpts(f, plan, { consented: true });
    const journaled: Op = (op, a) => op === 'rename' && a.at(-1)!.endsWith(path.join('.izzy-ds', 'journal.json')) && text(MANIFEST_PATH) !== before;
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, opts()), journaled)).stopped).toBe(true);
    const merged = merge();
    const copy = backupPath(plan.digest, MANIFEST_PATH);
    for (const attempt of [() => applyPlan(f.root, opts()), () => rollbackPending(f.root, f.env), () => applyPlan(f.root, opts())]) {
      const err = await caught(attempt());
      expect(err).toMatchObject({ name: 'PlanError', code: 'pending' });
      expect(text(copy)).toBe(before);
      expect(text(backupPath(plan.digest, KIT))).toBe('old\n');
      expect(text(MANIFEST_PATH)).toBe(merged);
      expect(message(err)).toContain(`the remove ${plan.digest} was applied, but ${MANIFEST_PATH} changed since`);
      // the whole way out: the file to delete, by its path, and the command to run
      const manifest = printedWord(path.join(realpathSync.native(f.root), ...MANIFEST_PATH.split('/')));
      expect(message(err)).toContain(
        `so izzy-ds deleted neither it nor ${JOURNAL_PATH}. A remove deletes this file as its last step, so to finish, save what you need from it, ` +
          `delete ${manifest} and run ${cliAt(f.root)} apply --rollback; the version from before the remove is ${copy} until then`,
      );
      expect(message(err)).not.toContain('no record');
    }
    rmSync(at(MANIFEST_PATH));
    await rollbackPending(f.root, f.env);
    expect([text(KIT), text(MANIFEST_PATH), text(JOURNAL_PATH)]).toEqual([null, null, null]);
    await nothingLeft();
    expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
  });
});

/** A remove of the one kit file, not yet applied. */
async function makeRemove() {
  await writeRepoFile(f.root, KIT, 'old\n');
  await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: OLD_ENTRY }, blocks: {} });
  const before = text(MANIFEST_PATH)!;
  const plan = await planned(f, draft('remove', [remove]));
  const run = () => applyPlan(f.root, applyOpts(f, plan, { consented: true }));
  const copies = () => [text(backupPath(plan.digest, MANIFEST_PATH)), text(backupPath(plan.digest, KIT))];
  return { plan, before, run, copies };
}
const gone = async () => {
  expect([text(KIT), text(MANIFEST_PATH), text(JOURNAL_PATH)]).toEqual([null, null, null]);
  await nothingLeft();
  expect(existsSync(at('.izzy-ds/staging'))).toBe(false);
};
const isFile = (rel: string, p = '') => p.endsWith(path.join(...rel.split('/'))) && !p.includes('staging');

// The clean-up of a committed remove: the manifest's delete, with its check inside it, then the sweep of the copies, then
// the journal. A refusal before the delete leaves the copies.
describe("a committed remove's clean-up", { timeout: SLOW }, () => {
  it.each(['the apply itself', 'a retry after a stop'])('a manifest replaced at the last look before its delete, %s: kept, the copies too', async (who) => {
    const arrange = async () => {
      const r = await makeRemove();
      if (who === 'the apply itself') return { ...r, clean: r.run };
      const journaled: Op = (op, a) => op === 'rename' && isFile(JOURNAL_PATH, a.at(-1)) && text(MANIFEST_PATH) !== r.before;
      expect((await stopAt(scope(), { n: 1, after: true }, r.run, journaled)).stopped).toBe(true);
      return { ...r, clean: () => rollbackPending(f.root, f.env) as Promise<unknown> };
    };
    const first = await arrange();
    const { count } = await looks(null, () => undefined, first.clean);
    expect(count).toBeGreaterThan(0);
    await gone();
    await dropFixture(f);
    f = await makeFixture();
    const { plan, before, clean, copies } = await arrange();
    let merged = '';
    const { said } = await looks(count, () => void (merged = merge()), clean);
    expect(merged).not.toBe('');
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(said).toContain(`the remove ${plan.digest} was applied, but ${MANIFEST_PATH} changed since`);
    expect(copies()).toEqual([before, 'old\n']);
    rmSync(at(MANIFEST_PATH));
    await rollbackPending(f.root, f.env);
    await gone();
  });

  it.skipIf(process.platform === 'win32')('a link put there at the last look before its delete: the link stays, the copies too', async () => {
    const committed = async () => {
      const r = await makeRemove();
      const journaled: Op = (op, a) => op === 'rename' && isFile(JOURNAL_PATH, a.at(-1)) && text(MANIFEST_PATH) !== r.before;
      expect((await stopAt(scope(), { n: 1, after: true }, r.run, journaled)).stopped).toBe(true);
      return r;
    };
    await committed();
    const { count } = await looks(null, () => undefined);
    await dropFixture(f);
    f = await makeFixture();
    const { before, copies } = await committed();
    const { said } = await looks(count, () => {
      writeFileSync(at('elsewhere.json'), text(MANIFEST_PATH)!);
      rmSync(at(MANIFEST_PATH));
      symlinkSync('../elsewhere.json', at(MANIFEST_PATH));
    });
    expect(said).toContain(`${MANIFEST_PATH} is now a link`);
    expect(lstatSync(at(MANIFEST_PATH)).isSymbolicLink()).toBe(true);
    expect(copies()).toEqual([before, 'old\n']);
  });

  const POINTS: Record<string, Op> = {
    "the manifest's delete": (op, a) => op === 'unlink' && isFile(MANIFEST_PATH, a[0]),
    'the sweep of the copies': (op, a) => op === 'rm' && (a[0] ?? '').includes(`${path.sep}staging${path.sep}`),
    "the journal's delete": (op, a) => op === 'unlink' && isFile(JOURNAL_PATH, a[0]),
  };
  // whether the copies are still there at each stop
  const STOPS = [
    ["the manifest's delete", false, true],
    ["the manifest's delete", true, true],
    ['the sweep of the copies', false, true],
    ['the sweep of the copies', true, false],
    ["the journal's delete", false, false],
    ["the journal's delete", true, false],
  ] as const;
  const stopped = async (point: string, after: boolean) => {
    const r = await makeRemove();
    expect((await stopAt(scope(), { n: 1, after }, r.run, POINTS[point]!)).stopped).toBe(true);
    return r;
  };

  it.each(STOPS)('stopped at %s (after it: %s): the copies there until the manifest is deleted, and a retry finishes', async (point, after, there) => {
    const { before, copies } = await stopped(point, after);
    expect(copies()).toEqual(there ? [before, 'old\n'] : [null, null]);
    await rollbackPending(f.root, f.env);
    await gone();
  });

  // past the journal's delete there is no remove left to finish
  it.each(STOPS.slice(0, -1))('stopped at %s (after it: %s), then a manifest merged in: a retry refuses, with what copies there were', async (point, after, there) => {
    const { plan, before, copies } = await stopped(point, after);
    const merged = merge();
    const said = message(await caught(rollbackPending(f.root, f.env)));
    expect(said).toContain(`the remove ${plan.digest} was applied, but ${MANIFEST_PATH} changed since`);
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(copies()).toEqual(there ? [before, 'old\n'] : [null, null]);
    expect((await loadJournal(f.root)).entries.at(-1)).toMatchObject({ command: 'remove' });
    rmSync(at(MANIFEST_PATH));
    await rollbackPending(f.root, f.env);
    await gone();
  });
});

// The bytes behind the link are the expected ones, so only a look at the path itself, not through it, tells
describe.skipIf(process.platform === 'win32')("a link put in the manifest's place, to a file with the same bytes", { timeout: SLOW }, () => {
  const link = () => {
    writeFileSync(at('elsewhere.json'), text(MANIFEST_PATH)!);
    rmSync(at(MANIFEST_PATH));
    symlinkSync('../elsewhere.json', at(MANIFEST_PATH));
  };
  const isLink = () => lstatSync(at(MANIFEST_PATH)).isSymbolicLink();
  it.each([
    ['before the commit reads it', (plan: Plan): Op => opens(plan, KIT)],
    ['before its save', (plan: Plan): Op => opens(plan, MANIFEST_PATH)],
    ['before the journal', (plan: Plan): Op => (op, a) => opens(plan, JOURNAL_PATH)(op, a) && text(MANIFEST_PATH)!.includes(sha256('new\n'))],
  ])('%s: the apply ends and the link stays', async (_name, when) => {
    const plan = await make('create');
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan)), when(plan), link);
    expect(err).toBeInstanceOf(ApplyError);
    expect(message(err)).toContain(`${MANIFEST_PATH} is now a link`);
    expect(isLink()).toBe(true);
    expect((await loadJournal(f.root)).entries).toEqual([]);
  });

  it.each([true, false])('while a rollback puts it back or deletes it (there was one: %s): the link stays', async (was) => {
    const plan = was ? await make('create') : await planned(f, draft('update', [create]));
    await killedBefore(plan, JOURNAL_PATH);
    let reads = 0;
    const when: Op = was ? opens(plan, MANIFEST_PATH) : (op, a) => readsManifest(op, a) && ++reads === 2;
    const said = message(await acting(() => rollbackPending(f.root, f.env), when, link));
    expect(isLink()).toBe(true);
    expect(said).toContain(`${MANIFEST_PATH}: `);
  });
});

// The target holds what the manifest held before the apply: read through the link, there would be nothing to restore
describe.skipIf(process.platform === 'win32')("a link in the manifest's place at a rollback's first read of it", { timeout: SLOW }, () => {
  // gone: only an apply that was never committed is undone without one of its copies (issue #314), so that one is stopped before
  // it saves its manifest, which then holds what it held before
  it.each([
    ['usable', JOURNAL_PATH, 'The version from before the apply is'],
    ['gone', MANIFEST_PATH, `${MANIFEST_PATH}: its copy from before the apply is gone; izzy-ds left it as it is`],
  ])('the staged copy %s: the link stays and is reported', async (copy, before, says) => {
    const plan = await make('create');
    const was = text(MANIFEST_PATH)!;
    await killedBefore(plan, before);
    if (copy === 'gone') rmSync(at(backupPath(plan.digest, MANIFEST_PATH)));
    const link = () => {
      writeFileSync(at('elsewhere.json'), was);
      rmSync(at(MANIFEST_PATH));
      symlinkSync('../elsewhere.json', at(MANIFEST_PATH));
    };
    // the kit file is restored before the manifest is looked at
    const said = message(await acting(() => rollbackPending(f.root, f.env), opens(plan, KIT), link));
    expect(lstatSync(at(MANIFEST_PATH)).isSymbolicLink()).toBe(true);
    expect(said).toContain(`${MANIFEST_PATH}: `);
    expect(said).toContain(says);
    expect(text(KIT)).toBe('old\n');
  });
});

describe("a manifest replaced while a rollback deletes the apply's own", { timeout: SLOW }, () => {
  const stoppedAfterItsFirst = async () => {
    const plan = await planned(f, draft('update', [create]));
    await killedBefore(plan, JOURNAL_PATH);
  };

  it('at the last look at the path before the delete: it is kept and named', async () => {
    await stoppedAfterItsFirst();
    const { count } = await looks(null, () => undefined);
    expect(count).toBeGreaterThan(0);
    expect(text(MANIFEST_PATH)).toBeNull();
    await dropFixture(f);
    f = await makeFixture();
    await stoppedAfterItsFirst();
    let merged = '';
    const { said } = await looks(count, () => void (merged = merge()));
    expect(merged).not.toBe('');
    expect(text(MANIFEST_PATH)).toBe(merged);
    expect(said).toContain(`${MANIFEST_PATH}: `);
    await nothingLeft();
  });
});

describe("a remove's record of the manifest it leaves", { timeout: SLOW }, () => {
  it('is the one it saved, not one read again: changed and put back before the journal, the remove finishes', async () => {
    await writeRepoFile(f.root, KIT, 'old\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: OLD_ENTRY }, blocks: {} });
    const plan = await planned(f, draft('remove', [remove]));
    let saved: string | null = null;
    const today = () => ((saved = text(MANIFEST_PATH)), merge(), TODAY);
    const back: Op = (op, a) => saved !== null && opens(plan, JOURNAL_PATH)(op, a);
    const result = await acting(() => applyPlan(f.root, applyOpts(f, plan, { consented: true, today })), back, () => writeFileSync(at(MANIFEST_PATH), saved!));
    expect(result).toMatchObject({ status: 'applied' });
    expect([text(KIT), text(MANIFEST_PATH), text(JOURNAL_PATH)]).toEqual([null, null, null]);
  });
});

describe('every other way to a rollback of a merged manifest', { timeout: SLOW }, () => {
  it("the journal's pending lost, so only this user's record names the apply: kept and named", async () => {
    const plan = await make('create');
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, JOURNAL_PATH);
    const merged = merge();
    writeFileSync(at(JOURNAL_PATH), JSON.stringify({ ...JSON.parse(text(JOURNAL_PATH)!), pending: null }));
    await keepsAndNames(plan, 'create', merged, before);
  });

  it('an apply that finishes a stopped rollback: the same', async () => {
    const plan = await make('create');
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, JOURNAL_PATH);
    const { stopped } = await stopAt(scope(), { n: 1, after: false }, () => rollbackPending(f.root, f.env), opens(plan, KIT));
    expect(stopped).toBe(true);
    expect((await loadJournal(f.root)).pending).toMatchObject({ rollingBack: true });
    await keepsAndNames(plan, 'create', merge(), before, () => applyPlan(f.root, applyOpts(f, plan)));
  });

  it("no record of this user's, taken over with --adopt: the same", async () => {
    const plan = await make('create');
    const before = text(MANIFEST_PATH)!;
    await killedBefore(plan, JOURNAL_PATH);
    const merged = merge();
    rmSync(pendingRecordPath(f.env));
    await keepsAndNames(plan, 'create', merged, before, () => adoptPending(f.root, f.env));
  });
});

describe('a manifest merged while a rollback restores it', { timeout: SLOW }, () => {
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
    asOlderRecord();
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

// The two sweeps of the rule, at the kill sweep's stride: every point with IZZY_KILL_SWEEP=1, every 9th otherwise. The commit's
// own calls on the manifest and the journal, from its read of the manifest to the journal's rename, are taken at any stride:
// the comparisons are there. Skipped on Windows, as the kill sweep is (a run stopped right
// after `open` keeps its file open); the tests above run there.
const STRIDE = process.env.IZZY_KILL_SWEEP === '1' ? 1 : 9;
describe.skipIf(process.platform === 'win32')('at every disk call of an apply', () => {
  const LIMIT = 30 * 60_000;
  const fresh = async () => {
    await dropFixture(f);
    f = await makeFixture();
    return make('create', install);
  };
  interface Counted {
    ops: number;
    commits: Set<number>; // the commit's own calls on the manifest and the journal
    begun: number; // the rename that makes the transaction pending
    claimed: number; // the rename that names it in the checkout's lock: killed before it, an apply is only told to roll back
    save: number; // the rename of the manifest's save
    journaled: number; // the rename that ends the transaction
    looked: number; // the journal's own comparison before that rename, after the manifest's (issue #234)
    command: [number, number]; // the last read of the manifest before the command, and the first after it
  }
  /** A counting run, with nothing merged: how many calls the apply makes, and which are which. */
  const counted = async (): Promise<Counted> => {
    const plan = await make('create', install);
    const names = [MANIFEST_PATH, JOURNAL_PATH].flatMap((p) => [path.basename(p), tempNameFor(plan.digest, 'file', p)]);
    const calls: { op: string; name: string; reads: boolean }[] = [];
    let ranAt = 0;
    const { runner } = fakeRunner(() => ((ranAt = calls.length), 0));
    await stopAt(scope(), null, () => applyPlan(f.root, applyOpts(f, plan, { runner })), (op, a) => {
      const to = (op === 'open' ? a[0] : a.at(-1))!;
      calls.push({ op, name: to.includes('staging') ? '(a staged copy)' : path.basename(to), reads: readsManifest(op, a) });
      return false;
    });
    const nth = (of: (c: (typeof calls)[number], n: number) => boolean) => calls.flatMap((c, i) => (of(c, i + 1) ? [i + 1] : []));
    const journals = nth((c) => c.op === 'rename' && c.name === path.basename(JOURNAL_PATH));
    const [save] = nth((c) => c.op === 'rename' && c.name === path.basename(MANIFEST_PATH));
    const temp = nth((c) => c.op === 'open' && c.name === tempNameFor(plan.digest, 'file', MANIFEST_PATH))[0]!;
    const reads = nth((c) => c.reads);
    const from = reads.findLast((n) => n < temp)!;
    const journaled = journals.at(-1)!;
    const found = {
      ops: calls.length,
      commits: new Set(nth((c, n) => n >= from && n <= journaled && names.includes(c.name))),
      begun: journals[0]!,
      claimed: nth((c, n) => n > journals[0]! && c.op === 'rename' && c.name === 'owner.json')[0]!,
      save: save!,
      journaled,
      looked: nth((c, n) => n < journaled && c.op === 'open' && c.name === path.basename(JOURNAL_PATH)).at(-1)!,
      command: [reads.findLast((n) => n <= ranAt)!, reads.find((n) => n > ranAt)!] as [number, number],
    };
    expect(found.claimed).toBeGreaterThan(found.begun);
    expect(found.claimed).toBeLessThan(found.command[0]);
    expect(found.command[1]).toBeLessThan(found.save);
    expect(found.save).toBeLessThan(found.journaled);
    expect(found.looked).toBe(found.journaled - 1); // nothing else is between the manifest's comparison and the rename
    return found;
  };

  it('a manifest merged right before the call, the apply going on: refused wherever the transaction is pending, but for the open windows', { timeout: LIMIT }, async () => {
    const c = await counted();
    let ended = 0;
    let points = 0;
    for (let n = 1; n <= c.ops; n++) {
      if (n % STRIDE !== 0 && !c.commits.has(n)) continue;
      points += 1;
      const p = await fresh();
      const before = text(MANIFEST_PATH)!;
      const point = `merged before call ${n}`;
      let calls = 0;
      let merged = '';
      const err = await acting(() => applyPlan(f.root, applyOpts(f, p)), () => ++calls === n, () => void (merged = merge()));
      // what stays open: the save's own rename; the command's window (known limit 4); the journal's own rename, and the
      // journal's comparison right before it: it comes last, since a journal changed after it would be overwritten, and a
      // manifest merged there is only kept (issue #234)
      const command = n > c.command[0] && n <= c.command[1];
      if (n > c.begun && n < c.looked && n !== c.save && !command) {
        ended += 1;
        expect(err, point).toBeInstanceOf(ApplyError);
        expect(message(err), point).toContain(MANIFEST_PATH);
        expect(text(MANIFEST_PATH), point).toBe(merged);
        await keepsAndNames(p, 'create', merged, before, undefined, point);
        continue;
      }
      if (n === c.save || n === c.looked || n === c.journaled || command) expect(err, point).toMatchObject({ status: 'applied' });
      if (n === c.save) expect(await hasMerged(), point).toBe(false);
      else expect(await hasMerged(), point).toBe(true);
      if (err instanceof Error) await caught(rollbackPending(f.root, f.env));
      expect(text(KIT), point).toBe(err instanceof Error ? 'old\n' : 'new\n');
      expect(await hasMerged(), point).toBe(n !== c.save);
      await nothingLeft(point);
    }
    console.info(`merged at a call: ${c.ops} calls (${[...c.commits].join(' ')} the commit's), ${points} taken, ${ended} refused`);
    expect(ended).toBeGreaterThan(5);
  });

  it('killed before or after the call, merged, applied again, rolled back: refused while the transaction is pending, the merged entry there whatever was applied', { timeout: LIMIT }, async () => {
    const { ops, commits, claimed } = await counted();
    let refused = 0;
    let points = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [false, true]) {
        if ((2 * n + (after ? 1 : 0)) % STRIDE !== 0 && !commits.has(n)) continue;
        const p = await fresh();
        const before = text(MANIFEST_PATH)!;
        const point = `${after ? 'after' : 'before'} call ${n}`;
        if (!(await stopAt(scope(), { n, after }, () => applyPlan(f.root, applyOpts(f, p)))).stopped) continue;
        points += 1;
        const pending = (await loadJournal(f.root)).pending !== null;
        const merged = merge();
        const again = await caught(applyPlan(f.root, applyOpts(f, p)));
        expect(await hasMerged(), `${point}, applied again`).toBe(true);
        if (pending) {
          refused += 1;
          const [code, says] = n < claimed || (n === claimed && !after) ? ['pending', `the apply ${p.digest} stopped before it finished`] : ['stale', `${MANIFEST_PATH} changed while the apply was interrupted`];
          expect(again, point).toMatchObject({ name: 'PlanError', code, message: expect.stringContaining(says) });
          expect(text(MANIFEST_PATH), point).toBe(merged);
          await keepsAndNames(p, 'create', merged, before, undefined, point);
          continue;
        }
        await caught(rollbackPending(f.root, f.env));
        expect(await hasMerged(), `${point}, rolled back`).toBe(true);
        await nothingLeft(point);
      }
    }
    console.info(`killed at a call, merged: ${ops} calls, ${points} kill points, ${refused} refused`);
    expect(refused).toBeGreaterThan(10);
  });

  // From its first write under the lock on: a run killed while it takes over a dead run's lock leaves that for the team to
  // delete, as its message says, whatever it was doing (kill-sweep.test.ts has the locks).
  it.each(['before the rollback', 'after its stop'])('a rollback killed before or after the call, the manifest merged %s: a second --rollback finishes and keeps it', { timeout: LIMIT }, async (when) => {
    const early = when === 'before the rollback';
    const start = async () => {
      const p = await fresh();
      const before = text(MANIFEST_PATH)!;
      await killedBefore(p, JOURNAL_PATH);
      return { p, before, merged: early ? merge() : null };
    };
    const { p: first } = await start();
    const temp = tempNameFor(first.digest, 'file', MANIFEST_PATH);
    const own = new Set<number>(); // the calls on the manifest itself, taken at any stride
    let ops = 0;
    let from = 0; // it marks the journal as rolling back
    await stopAt(scope(), null, () => caught(rollbackPending(f.root, f.env)), (op, a) => {
      ops += 1;
      if (from === 0 && opens(first, JOURNAL_PATH)(op, a)) from = ops;
      if (readsManifest(op, a) || (a[0] ?? '').endsWith(temp)) own.add(ops);
      return false;
    });
    expect(from).toBeGreaterThan(0);
    // What a stop leaves, by this user's record: still to restore (the next --rollback decides the manifest), the restores
    // done and their kept list recorded (it only cleans up and reports that list), or gone (the rollback was over)
    const taken = { open: 0, marked: 0, over: 0 };
    for (let n = from; n <= ops; n++) {
      for (const after of [false, true]) {
        if ((2 * n + (after ? 1 : 0)) % STRIDE !== 0 && !own.has(n)) continue;
        const { p, before, merged: earlier } = await start();
        const point = `${after ? 'after' : 'before'} call ${n} of the rollback`;
        if (!(await stopAt(scope(), { n, after }, () => caught(rollbackPending(f.root, f.env)))).stopped) continue;
        const record = recordLeft();
        const state = record === undefined ? 'over' : record.kept === undefined ? 'open' : 'marked';
        taken[state] += 1;
        const merged = earlier ?? merge();
        const result = await caught(rollbackPending(f.root, f.env));
        const said = message(result);
        const at = `${point} (${state})`;
        expect(text(MANIFEST_PATH), at).toBe(merged);
        expect(text(KIT), at).toBe('old\n');
        await nothingLeft(at);
        const copy = backupPath(p.digest, MANIFEST_PATH);
        // a merge there before the rollback was kept by it, so its list has it; one made after its stop is seen only while
        // the restores are still to come
        const names = state === 'open' || (state === 'marked' && early);
        if (names) {
          expect(said, at).toContain(`${MANIFEST_PATH}: `);
          expect(said, at).toContain(`The version from before the apply is ${copy}`);
        } else {
          expect(said, at).not.toContain(copy);
        }
        // merged before: the copy stays for the team, whether or not anything was left to say
        if (names || early) expect(text(copy), at).toBe(before);
        if (state === 'over') expect(result, at).not.toBeInstanceOf(Error);
      }
    }
    console.info(`rollback killed, merged ${when}: ${ops - from + 1} calls, stops by state ${JSON.stringify(taken)}`);
    expect(Math.min(taken.open, taken.marked, taken.over)).toBeGreaterThan(0);
  });
});
