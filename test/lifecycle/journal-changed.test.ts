// Issue #234: a journal that something else changed (a merge, a checkout) while an apply runs, or while one is stopped, is
// never overwritten: the apply ends and says so, and `apply --rollback` finishes from this user's record, keeps the journal
// and names it. What the transaction counts as its own is the journal it read, and each one it wrote.
// Repos, kit texts and journal entries are test inputs.
import { existsSync, lstatSync, mkdirSync, promises, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, adoptPending, applyPlan, assertMayPlan, finishStoppedRemove, pendingRefusal, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, journalText, loadJournal, saveJournal, type Journal } from '../../src/lifecycle/plan/journal.js';
import { draftedState } from '../../src/lifecycle/plan/plan-file.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath, shellWord } from '../../src/lifecycle/user-dir.js';
import { limit } from '../helpers/limits.js';
import { writeRepoFile } from '../support/repo.js';
import { TODAY, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';

const KIT = '.agents/skills/izzy-ds/SKILL.md';
const OTHER = '.agents/skills/izzy-ds/playbooks/other.md'; // no step of any plan here touches it
const SOURCE = 'templates/x.md';
const SLOW = limit(60_000); // up to three applies a test: 5 s is short on a loaded machine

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
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const create: ApplyStep = { kind: 'create', path: KIT, contents: 'new\n', owner: 'kit', source: SOURCE };

/** What a merge does: one more entry in the manifest, written whatever lock is held. */
function mergeManifest(): void {
  const now = JSON.parse(text(MANIFEST_PATH)!) as { files: object };
  writeFileSync(at(MANIFEST_PATH), `${JSON.stringify({ ...now, files: { ...now.files, [OTHER]: { digest: sha256('merged\n'), source: null } } }, null, 2)}\n`);
}
async function make(...steps: ApplyStep[]): Promise<Plan> {
  await writeRepoFile(f.root, KIT, 'old\n');
  await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: { digest: sha256('old\n'), source: null } }, blocks: {} });
  return planned(f, draft('update', steps, { packageManager: 'npm' }));
}

const message = (e: unknown) => (e instanceof Error ? e.message : `finished ${JSON.stringify(e)}`);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
type Op = (op: string, args: readonly string[]) => boolean;
/** The open of the temp file that the journal is written through: after it was read, before the comparison. */
const writesJournal = (plan: Plan): Op => (op, a) => op === 'open' && (a[0] ?? '').endsWith(tempNameFor(plan.digest, 'file', JOURNAL_PATH));
const rollback = () => rollbackPending(f.root, f.env);

type Json = { version: 1; entries: { id: string }[]; pending: ({ id: string } & Record<string, unknown>) | null };
const now = (): Json => JSON.parse(text(JOURNAL_PATH) ?? '{"version":1,"entries":[],"pending":null}') as Json;
/** The entry a checkout brings: a teammate's plan, applied and committed. */
const entry = (id = THEIRS) => ({ id, command: 'update', phase: 'update', appliedAt: TODAY, kitVersion: '0.0.0', edits: [], runs: [], created: [], deleted: [], left: {} });
/** What a checkout does to the journal: the team's, with no pending apply in it. Its layout isn't izzy-ds's, so its bytes tell. */
function checkOut(j: Partial<Json> = {}): string {
  const bytes = JSON.stringify({ version: 1, entries: [entry()], pending: null, ...j }, null, 1);
  // another file renamed into its place, as git writes one: a new inode, never the old file rewritten
  writeFileSync(at('.checked-out'), bytes);
  renameSync(at('.checked-out'), at(JOURNAL_PATH));
  return bytes;
}
/** The same where the working copy's pending apply survived (a stash and a pop around a pull). */
const mergeIn = (id = THEIRS) => checkOut({ entries: [...now().entries, entry(id)], pending: now().pending });

/** Runs `run`, and `act` once, right before the n-th disk call `when` names. */
async function acting(run: () => Promise<unknown>, when: Op, act: () => void, n = 1): Promise<unknown> {
  let seen = 0;
  let result: unknown;
  await stopAt(scope(), null, async () => (result = await caught(run())), (op, a) => {
    if (when(op, a) && ++seen === n) act();
    return false;
  });
  expect(seen).toBeGreaterThanOrEqual(n);
  return result;
}
/** This repo's per-user record, if one is left. */
function recordLeft(): Record<string, unknown> | undefined {
  const file = pendingRecordPath(f.env);
  return existsSync(file) ? Object.values((JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, Record<string, unknown>> }).transactions)[0] : undefined;
}
/** Nothing of a transaction is left: no record of this repo's, no lock, no temp file, no staging folder. */
function nothingLeft(point = ''): void {
  expect(recordLeft(), point).toBeUndefined();
  const names = [f.home, at('.izzy-ds')].flatMap((d) => (existsSync(d) ? readdirSync(d, { recursive: true, encoding: 'utf8' }) : []));
  expect(names.filter((n) => n.includes('.lock') || path.basename(n).startsWith('.izzy-tmp-') || n.startsWith(`staging${path.sep}`)), point).toEqual([]);
}

const BY = 'by something else (a merge or a checkout, for example)';
const KEPT = `${JOURNAL_PATH}: it changed since the apply began, ${BY}; izzy-ds kept it, and took out only this apply's own pending mark, if it was there`;
const FINISHED = "the rollback finished, but izzy-ds kept what it couldn't safely undo: ";
const REMOVED = `${JOURNAL_PATH} changed while the apply ran and was put back since; izzy-ds removed it, because the apply had made it and it held only the apply's own pending mark`;
const stays = () =>
  `rolling back finished, but ${JOURNAL_PATH} changed while izzy-ds was applying the plan, ${BY}, so izzy-ds overwrote nothing in it; ` +
  `run ${cliAt(f.root)} apply --rollback, which keeps it and ends the apply, then plan again`;
/** The apply's refusal: `why`, its own files rolled back, the journal `there` left, and the transaction still pending. */
async function staysPending(plan: Plan, err: unknown, there: string | null, point = ''): Promise<void> {
  expect(err, point).toBeInstanceOf(ApplyError);
  expect(message(err), point).toContain(stays());
  expect(text(JOURNAL_PATH), point).toBe(there);
  expect(text(KIT), point).toBe('old\n');
  expect(recordLeft(), point).toMatchObject({ id: plan.digest });
  await expect(assertMayPlan(f.root, f.env), point).rejects.toMatchObject({ code: 'pending' });
}
/** One --rollback finishes, keeps the journal as `kept`, and names it. */
async function keepsAndNames(kept: string | null, run: () => Promise<unknown> = rollback, point = ''): Promise<string> {
  const said = message(await caught(run()));
  expect(said, point).toBe(`${FINISHED}${KEPT}.`);
  expect(text(JOURNAL_PATH), point).toBe(kept);
  expect(text(KIT), point).toBe('old\n');
  nothingLeft(point);
  return said;
}

const THEIRS = `sha256:${'a'.repeat(64)}`; // the id of the entry a checkout brings
describe('a journal checked out while an update runs', { timeout: SLOW }, () => {
  it.each(['the command fails', 'the command succeeds'])('%s: the entry the checkout brought is still there', async (name) => {
    // a first applied plan gives a real journal entry; the "branch" is the same journal with that entry twice, under another id
    expect(await applyPlan(f.root, applyOpts(f, await make(create)))).toMatchObject({ status: 'applied' });
    const plan = await planned(f, draft('update', [{ ...create, contents: 'newer\n' }, install], { packageManager: 'npm' }));
    const { runner } = fakeRunner(() => {
      const j = JSON.parse(text(JOURNAL_PATH)!) as { entries: object[]; pending: unknown };
      writeFileSync(at(JOURNAL_PATH), JSON.stringify({ ...j, entries: [...j.entries, { ...j.entries[0], id: THEIRS }], pending: null }, null, 2));
      mergeManifest();
      return name === 'the command fails' ? 1 : 0;
    });
    await caught(applyPlan(f.root, applyOpts(f, plan, { runner })));
    expect((await loadJournal(f.root)).entries.map((e) => e.id)).toContain(THEIRS);
  });
});

describe('a journal changed while an apply runs', { timeout: SLOW }, () => {
  it.each(['the command fails', 'the command succeeds'])('checked out during a command, %s: the apply ends pending, and --rollback keeps it and names it', async (name) => {
    const plan = await make(create, install);
    let theirs = '';
    const { runner } = fakeRunner(() => ((theirs = checkOut()), name === 'the command fails' ? 1 : 0));
    const err = await caught(applyPlan(f.root, applyOpts(f, plan, { runner })));
    expect(message(err)).toBe(
      name === 'the command fails'
        ? `step 2 failed: npm install exited with code 1; ${stays()}`
        : `step 2 failed: ${JOURNAL_PATH} changed since izzy-ds last read or wrote it; ${stays()}`,
    );
    await staysPending(plan, err, theirs);
    expect(await caught(applyPlan(f.root, applyOpts(f, plan)))).toMatchObject({ code: 'pending', message: expect.stringContaining(`the rollback of the apply ${plan.digest} stopped before it finished`) });
    await keepsAndNames(theirs);
    await assertMayPlan(f.root, f.env);
  });

  it('checked out while the begin saves its own: nothing is begun, and the plan can be applied again', async () => {
    const plan = await make(create);
    let theirs = '';
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan)), writesJournal(plan), () => void (theirs = checkOut()));
    expect(message(err)).toBe(
      `starting the apply failed: ${JOURNAL_PATH} changed since izzy-ds last read or wrote it; nothing in the repo was changed and nothing is pending: fix what made it fail, then apply the plan again`,
    );
    expect([text(JOURNAL_PATH), text(KIT)]).toEqual([theirs, 'old\n']);
    nothingLeft();
    expect(await applyPlan(f.root, applyOpts(f, plan))).toMatchObject({ status: 'applied' });
    expect(now().entries.map((e) => e.id)).toEqual([THEIRS, plan.digest]);
  });

  it("right after the begin saved its own: what the apply holds is the journal it saved, not one read again", async () => {
    const plan = await make(create);
    let theirs = '';
    // the first disk call after the journal's rename that writes: the lock's record, which stops naming the begin
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'rename' && now().pending !== null && path.basename(a.at(-1)!) === 'owner.json', () => void (theirs = checkOut()));
    await staysPending(plan, err, theirs);
    await keepsAndNames(theirs);
  });

  it("while the commit's own is written: the plan is not journaled as applied", async () => {
    const plan = await make(create);
    let theirs = '';
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan)), writesJournal(plan), () => void (theirs = checkOut()), 2);
    await staysPending(plan, err, theirs);
    await keepsAndNames(theirs);
  });

  it.each([
    ['the mark that it is rolling back', 2],
    ["the end of its `pending`", 3],
  ] as const)('while a failed apply writes %s: the same', async (_, n) => {
    await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null })); // so the end is a write, not a delete
    const plan = await make(create, install);
    let theirs = '';
    const { runner } = fakeRunner(() => 1);
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan, { runner })), writesJournal(plan), () => void (theirs = checkOut()), n);
    await staysPending(plan, err, theirs);
    await keepsAndNames(theirs);
  });

  it('right before a failed apply deletes the journal it had created: it is kept', async () => {
    const plan = await make(create, install);
    let theirs = '';
    const { runner } = fakeRunner(() => 1);
    const err = await looks(() => void (theirs = checkOut()), () => applyPlan(f.root, applyOpts(f, plan, { runner })));
    await staysPending(plan, err, theirs);
    await keepsAndNames(theirs);
  });

  it('one that still names the apply, with an entry more: a plain apply finishes the rollback and never resumes, and the entry stays', async () => {
    const plan = await make(create, install);
    let theirs = '';
    const { runner } = fakeRunner(() => ((theirs = mergeIn()), 1));
    await staysPending(plan, await caught(applyPlan(f.root, applyOpts(f, plan, { runner }))), theirs);
    expect(now().pending).toMatchObject({ id: plan.digest });
    expect(now().pending).not.toHaveProperty('rollingBack');
    const again = fakeRunner(() => 0);
    const err = await caught(applyPlan(f.root, applyOpts(f, plan, { runner: again.runner })));
    expect(message(err)).toContain('its rollback was interrupted; izzy-ds finished the rollback (nothing needed restoring). Nothing was applied');
    expect(message(err)).toContain(KEPT);
    expect(again.calls).toEqual([]);
    expect(now()).toEqual({ version: 1, entries: [entry()], pending: null });
    expect(text(KIT)).toBe('old\n');
    nothingLeft();
  });

  it.each(['no longer names the apply', 'still names it'])('a file left too, and the journal %s: the message names both, nothing resumes, and the rollback finishes', async (what) => {
    const plan = await make(create, install);
    const names = what === 'still names it';
    let theirs = '';
    const { runner } = fakeRunner(() => {
      theirs = names ? mergeIn() : checkOut();
      rmSync(at(KIT));
      symlinkSync('elsewhere', at(KIT)); // the path itself is a link now: nothing is put back through it
      return 1;
    });
    const said = message(await caught(applyPlan(f.root, applyOpts(f, plan, { runner }))));
    expect(said).toContain('the rollback is not finished');
    expect(said).toContain(`${KIT}: `);
    expect(said).toContain(`${JOURNAL_PATH}: it changed while izzy-ds was applying the plan, ${BY}; izzy-ds left it as it is; run ${cliAt(f.root)} apply --rollback`);
    expect(text(JOURNAL_PATH)).toBe(theirs);
    const again = fakeRunner(() => 0);
    if (names) expect(message(await caught(applyPlan(f.root, applyOpts(f, plan, { runner: again.runner }))))).toContain('its rollback was interrupted; izzy-ds finished the rollback');
    else {
      expect(message(await caught(rollback()))).toContain(KEPT);
      expect(text(JOURNAL_PATH)).toBe(theirs);
    }
    expect(again.calls).toEqual([]);
    expect(now()).toEqual({ version: 1, entries: [entry()], pending: null });
    expect(recordLeft()).toBeUndefined();
  });

  // Issues #232 and #234 together: what the apply leaves at a link's target is found by the record, whatever the journal says
  it("checked out during a command, the agent folder a link: the apply's leftovers below it go or are named, and what the checkout brought stays", async () => {
    const DIR = 'tools/claude';
    mkdirSync(at(`${DIR}/skills/izzy-ds`), { recursive: true });
    if (process.platform === 'win32') symlinkSync(at(DIR), at('.claude'), 'junction');
    else symlinkSync(DIR, at('.claude'));
    const SKILL = 'skills/izzy-ds/SKILL.md'; // there before the apply
    const GONE = 'commands/izzy-ds/a.md'; // in two folders that nothing else is in
    const BESIDE = 'agents/b.md'; // the checkout puts the team's file beside it
    const REMADE = 'hooks/izzy-ds/c.md'; // the checkout makes its folder again
    writeFileSync(at(`${DIR}/${SKILL}`), 'old\n');
    const steps = [SKILL, GONE, BESIDE, REMADE].map((p): ApplyStep => ({ kind: 'create', path: `.claude/${p}`, contents: 'new\n', owner: 'kit' }));
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [`.claude/${SKILL}`]: { digest: sha256('old\n'), source: null } }, blocks: {} });
    const plan = await planned(f, draft('update', [...steps, install], { packageManager: 'npm' }));
    const temp = `${DIR}/commands/izzy-ds/${tempNameFor(plan.digest, 'file', `.claude/${GONE}`)}`;
    let theirs = '';
    const { runner } = fakeRunner(() => {
      for (const p of [SKILL, GONE, BESIDE, REMADE]) expect(text(`${DIR}/${p}`)).toBe('new\n');
      theirs = checkOut();
      writeFileSync(at(`${DIR}/${SKILL}`), 'theirs\n');
      writeFileSync(at(`${DIR}/agents/team.md`), 'theirs\n');
      renameSync(at(`${DIR}/hooks/izzy-ds`), at('tools/away')); // away, not deleted: its inode isn't given to the next one
      mkdirSync(at(`${DIR}/hooks/izzy-ds`));
      writeFileSync(at(temp), 'new\n'); // the apply's own temporary file, by its name, as a write that couldn't delete it leaves it
      return 0;
    });
    /** Every entry at the link's target, with each file's text. */
    const below = () =>
      Object.fromEntries(
        readdirSync(at(DIR), { recursive: true, encoding: 'utf8' })
          .map((p) => p.split(path.sep).join('/'))
          .map((p) => [p, lstatSync(at(`${DIR}/${p}`)).isDirectory() ? null : text(`${DIR}/${p}`)]),
      );
    const stay = { agents: null, 'agents/team.md': 'theirs\n', hooks: null, 'hooks/izzy-ds': null, skills: null, 'skills/izzy-ds': null, [SKILL]: 'theirs\n' };

    const moved = `.claude/${REMADE}: its folder .claude/hooks/izzy-ds isn't the one the apply created (through the symlink .claude, which leads to ${realpathSync.native(at(DIR))})`;
    // listed for what it holds; `agents` holds only the team's file, so it stays without a word (issue #232)
    const folders = [".claude/hooks/izzy-ds: it isn't the folder the apply created", `.claude/hooks: the apply made it in ${DIR}/hooks, and it isn't empty; delete it once it is`].map((l) => `${l}; izzy-ds left it as it is`);

    const err = await caught(applyPlan(f.root, applyOpts(f, plan, { runner })));
    expect(err).toBeInstanceOf(ApplyError);
    expect(message(err)).toBe(
      `step 5 failed: ${JOURNAL_PATH} changed since izzy-ds last read or wrote it; the rollback is not finished: it restored .claude/${BESIDE}, .claude/${GONE} but couldn't restore ` +
        [
          moved,
          `.claude/${SKILL}: it doesn't hold what this apply wrote, and ${JOURNAL_PATH} was replaced while the plan was applied (a checkout or a merge), so it may be a teammate's: izzy-ds left it as it is`,
          ...folders,
          `${JOURNAL_PATH}: it changed while izzy-ds was applying the plan, ${BY}; izzy-ds left it as it is`,
        ].join('; ') +
        `; run ${cliAt(f.root)} apply --rollback`,
    );
    expect([below(), text(JOURNAL_PATH)]).toEqual([stay, theirs]);
    expect(recordLeft()).toMatchObject({ id: plan.digest, rollingBack: true });
    await expect(assertMayPlan(f.root, f.env)).rejects.toMatchObject({ code: 'pending' });

    expect(message(await caught(rollback()))).toBe(
      FINISHED +
        [
          // Wrong, and main prints it too, whatever the journal holds: the first rollback deleted this file and its folders, so
          // nothing is left to undo. The line goes with the fix of #246
          `.claude/${GONE}: its folder ${DIR}/commands is gone (through the symlink .claude, which leads to ${realpathSync.native(at(DIR))}); izzy-ds left it as it is. To undo it in the folder the apply worked in, delete ${DIR}/${GONE}, if the apply created it`,
          `${moved}; izzy-ds left it as it is. To undo it in the folder the apply worked in, delete ${DIR}/${REMADE}, if the apply created it`,
          `.claude/${SKILL}: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${backupPath(plan.digest, `.claude/${SKILL}`)}`,
          ...folders,
          KEPT,
          `Delete ${stagingDir(plan.digest)} once you no longer need it.`,
        ].join('. '),
    );
    expect([below(), text(JOURNAL_PATH), recordLeft()]).toEqual([stay, theirs, undefined]);
    await assertMayPlan(f.root, f.env);
  });

  it('gone (a branch without one): none is made again, and it is named as gone', async () => {
    await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
    const plan = await make(create, install);
    const { runner } = fakeRunner(() => (rmSync(at(JOURNAL_PATH)), 1));
    await staysPending(plan, await caught(applyPlan(f.root, applyOpts(f, plan, { runner }))), null);
    const said = message(await caught(rollback()));
    expect(said).toBe(`${FINISHED}${JOURNAL_PATH}: it is gone since the apply began, removed ${BY}; izzy-ds made no new one.`);
    expect(text(JOURNAL_PATH)).toBeNull();
    nothingLeft();
  });

  it('left with merge-conflict markers: not overwritten; --rollback says what to do, and finishes once it is resolved', async () => {
    const plan = await make(create, install);
    const torn = '<<<<<<< ours\n{}\n=======\n{}\n>>>>>>> theirs\n';
    const { runner } = fakeRunner(() => (writeFileSync(at(JOURNAL_PATH), torn), 0));
    const err = await caught(applyPlan(f.root, applyOpts(f, plan, { runner })));
    expect(message(err)).toContain(stays());
    expect(text(JOURNAL_PATH)).toBe(torn);
    expect(message(await caught(rollback()))).toContain('holds git merge-conflict markers');
    expect(text(JOURNAL_PATH)).toBe(torn);
    await keepsAndNames(checkOut());
  });

  it.skipIf(process.platform === 'win32').each(['during a command', "while the commit's own is written", 'right before a failed apply marks it', 'right before a failed apply deletes it'])("a link put in the journal's place %s, to a file with the same bytes: the link stays, the files are rolled back", async (when) => {
    const plan = await make(create, install);
    const link = () => {
      writeFileSync(at('.izzy-ds/same.json'), text(JOURNAL_PATH)!);
      rmSync(at(JOURNAL_PATH));
      symlinkSync('same.json', at(JOURNAL_PATH));
    };
    const fails = when.startsWith('right before a failed apply');
    let ran = false;
    const { runner } = fakeRunner(() => (when === 'during a command' && link(), (ran = true), fails ? 1 : 0));
    const run = () => applyPlan(f.root, applyOpts(f, plan, { runner }));
    // the rollback's two writes of this user's record: its mark, then its kept list, each right before the journal's own
    const marks: Op = (op, a) => ran && op === 'rename' && a.at(-1)!.endsWith(path.join('izzy-ds', 'pending.json'));
    const err = when === 'during a command' ? await caught(run()) : await acting(run, fails ? marks : writesJournal(plan), link, !fails || when.endsWith('deletes it') ? 2 : 1);
    expect(message(err)).toContain(stays());
    expect(readdirSync(at('.izzy-ds'), { withFileTypes: true }).find((d) => d.name === 'journal.json')?.isSymbolicLink()).toBe(true);
    expect(JSON.parse(text('.izzy-ds/same.json')!)).toMatchObject({ pending: { id: plan.digest } });
    expect(text(KIT)).toBe('old\n');
    // --rollback never reads state through a link; with it gone, it finishes
    expect(await caught(rollback())).toMatchObject({ name: 'PlanError' });
    rmSync(at(JOURNAL_PATH));
    expect(message(await caught(rollback()))).toBe(`${FINISHED}${KEPT}.`);
    nothingLeft();
  });

  it('nothing changed: a journal save that fails after its rename is still taken back by the rollback', async () => {
    await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
    const plan = await make(create);
    const real = promises.rename;
    let failed = false;
    Object.assign(promises, {
      rename: async (from: string, to: string) => {
        await real(from, to);
        if (failed || !to.endsWith(path.join('.izzy-ds', 'journal.json')) || now().entries.length !== 2) return;
        failed = true;
        throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      },
    });
    syncBuiltinESMExports();
    try {
      expect(message(await caught(applyPlan(f.root, applyOpts(f, plan))))).toContain('the plan was rolled back (restored');
    } finally {
      Object.assign(promises, { rename: real });
      syncBuiltinESMExports();
    }
    expect(failed).toBe(true);
    expect(now()).toEqual({ version: 1, entries: [entry(OWN)], pending: null });
    nothingLeft();
  });
});

const OWN = `sha256:${'b'.repeat(64)}`; // an entry that was there before the apply
/** `act` right before the last look (lstat) at the journal's path before its delete (the manifest's: before its own check starts): `run` counts the looks, then, after `again`, runs again. */
async function looks(act: () => void, run: () => Promise<unknown>, name = 'journal.json', again: () => Promise<unknown> = async () => undefined): Promise<unknown> {
  const real = { lstat: promises.lstat, unlink: promises.unlink };
  const isIt = (p: unknown) => typeof p === 'string' && p.endsWith(path.join('.izzy-ds', name)) && !p.includes('staging');
  const count = async (go: () => Promise<unknown>, at: number | null) => {
    let n = 0;
    let last = 0;
    Object.assign(promises, {
      lstat: async (...a: Parameters<typeof real.lstat>) => {
        if (isIt(a[0]) && ++n === at) act();
        return real.lstat(...a);
      },
      unlink: async (p: string) => {
        if (isIt(p)) last = n;
        return real.unlink(p);
      },
    });
    syncBuiltinESMExports();
    try {
      return { result: await caught(go()), last };
    } finally {
      Object.assign(promises, real);
      syncBuiltinESMExports();
    }
  };
  const { last } = await count(run, null);
  expect(last).toBeGreaterThan(0);
  await again();
  return (await count(run, name === 'journal.json' ? last : last - 1)).result;
}

/** This run as Windows has it: a process with no uid, so nothing says whose a pending apply is but this user's own record. */
function noUid(): void {
  const real = Object.getOwnPropertyDescriptor(process, 'getuid');
  const before = undo;
  Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true });
  undo = () => {
    if (real === undefined) delete (process as { getuid?: unknown }).getuid;
    else Object.defineProperty(process, 'getuid', real);
    before();
  };
}

/** An apply killed right before its commit writes the journal: the files and the manifest are the apply's. */
async function killed(plan: Plan): Promise<void> {
  expect((await stopAt(scope(), { n: 2, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), writesJournal(plan))).stopped).toBe(true);
  expect(text(KIT)).toBe('new\n');
}
describe('a journal changed while an apply is stopped', { timeout: SLOW }, () => {
  it.each([true, false])('it no longer names the apply (there was one when it began: %s): kept byte for byte, and named', async (was) => {
    if (was) await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
    const plan = await make(create);
    await killed(plan);
    const theirs = checkOut();
    expect(await caught(applyPlan(f.root, applyOpts(f, plan)))).toMatchObject({ code: 'pending', message: expect.stringContaining(`the apply ${plan.digest} stopped before it finished`) });
    expect(text(JOURNAL_PATH)).toBe(theirs);
    await keepsAndNames(theirs);
  });

  it('gone: none is made again, and it is named as gone', async () => {
    await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
    await killed(await make(create));
    rmSync(at(JOURNAL_PATH));
    expect(message(await caught(rollback()))).toBe(`${FINISHED}${JOURNAL_PATH}: it is gone since the apply began, removed ${BY}; izzy-ds made no new one.`);
    expect([text(JOURNAL_PATH), text(KIT)]).toEqual([null, 'old\n']);
    nothingLeft();
  });

  it('checked out as it was when the apply began: a clean rollback, and its bytes stay', async () => {
    const was = JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null });
    await writeRepoFile(f.root, JOURNAL_PATH, was);
    await killed(await make(create));
    writeFileSync(at(JOURNAL_PATH), was);
    expect(await rollback()).toContain(KIT);
    expect(text(JOURNAL_PATH)).toBe(was);
    nothingLeft();
  });

  it('it still names the apply and has an entry more: only `pending` goes on a rollback, and a resume adds its own entry', async () => {
    const plan = await make(create);
    await killed(plan);
    mergeIn();
    expect(await rollback()).toContain(KIT);
    expect(now()).toEqual({ version: 1, entries: [entry()], pending: null });
    nothingLeft();

    await dropFixture(f);
    f = await makeFixture();
    const other = await make(create);
    await killed(other);
    mergeIn();
    expect(await applyPlan(f.root, applyOpts(f, other))).toMatchObject({ status: 'applied' });
    expect(now().entries.map((e) => e.id)).toEqual([THEIRS, other.digest]);
    expect(now().pending).toBeNull();
    nothingLeft();
  });

  it.each(['', ' (no uid, as on Windows)'])("it names someone else's apply as pending%s: this user's own is finished, that journal kept byte for byte, and what is still pending is said", async (uid) => {
    if (uid !== '') noUid();
    const plan = await make(create);
    await killed(plan);
    const foreign = { ...now().pending!, id: OWN, backups: {}, stateDir: '/nowhere/izzy-ds' };
    const theirs = checkOut({ pending: foreign });
    for (const run of [() => applyPlan(f.root, applyOpts(f, plan)), () => assertMayPlan(f.root, f.env)]) {
      expect(await caught(run())).toMatchObject({ code: 'pending', message: expect.stringContaining(`the apply ${plan.digest} stopped before it finished; run ${cliAt(f.root)} apply --rollback`) });
    }
    const notes: string[] = [];
    await keepsAndNames(theirs, () => rollbackPending(f.root, f.env, { note: (n) => void notes.push(n) }));
    expect(notes.join('\n')).toContain(OWN);
    // then it is that apply's own refusal, as before
    expect(await caught(rollback())).toMatchObject({ code: 'pending', message: expect.stringContaining(OWN) });
    expect(text(JOURNAL_PATH)).toBe(theirs);
  });
});

describe('a journal changed while a rollback runs', { timeout: SLOW }, () => {
  const UNSETTLED = (id: string) =>
    `${FINISHED}${JOURNAL_PATH}: it changed again and again while izzy-ds was rolling the apply back, or can't be read, so izzy-ds left it as it is; ` +
    `if it still names the apply ${id} as pending, run ${cliAt(f.root)} apply --rollback --adopt.`;
  const start = async () => {
    await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
    const plan = await make(create);
    await killed(plan);
    return plan;
  };
  it.each([
    ['its mark', 1],
    ['the end of `pending`', 2],
  ] as const)('while %s is written: read and decided again, so the one run finishes', async (_, n) => {
    const plan = await start();
    let theirs = '';
    expect(message(await acting(rollback, writesJournal(plan), () => void (theirs = checkOut()), n))).toBe(`${FINISHED}${KEPT}.`);
    expect([text(JOURNAL_PATH), text(KIT)]).toEqual([theirs, 'old\n']);
    nothingLeft();

    await dropFixture(f);
    f = await makeFixture();
    const again = await start();
    const said = message(await acting(rollback, writesJournal(again), () => void mergeIn(), n)); // still naming the apply
    expect(said).toBe(`${FINISHED}${KEPT}.`);
    expect(now()).toEqual({ version: 1, entries: [entry(OWN), entry()], pending: null });
    nothingLeft();
  });

  it('nothing changed, killed right after it ended `pending`: the next one finishes, and names no journal', async () => {
    const plan = await start();
    const ended: Op = (op, a) => op === 'rename' && a.at(-1)!.endsWith(path.join('.izzy-ds', 'journal.json')) && now().pending?.rollingBack === true;
    expect((await stopAt(scope(), { n: 1, after: true }, rollback, ended)).stopped).toBe(true);
    expect(now()).toEqual({ version: 1, entries: [entry(OWN)], pending: null });
    expect(recordLeft()).toMatchObject({ id: plan.digest, kept: [] });
    expect(await rollback()).toEqual([]);
    nothingLeft();
  });

  it('changed at every write it tries: the run still finishes, that journal kept and named, and --adopt ends what it names', async () => {
    const plan = await start();
    let writes = 0;
    let last = '';
    let result: unknown;
    await stopAt(scope(), null, async () => (result = await caught(rollback())), (op, a) => {
      if (writesJournal(plan)(op, a)) last = mergeIn(`sha256:${String(++writes).padStart(64, '0')}`);
      return false;
    });
    expect(writes).toBe(10); // five tries for the mark, five for the end
    expect(message(result)).toBe(UNSETTLED(plan.digest));
    expect([text(JOURNAL_PATH), text(KIT)]).toEqual([last, 'old\n']);
    expect(now().pending).toMatchObject({ id: plan.digest });
    nothingLeft();
    await caught(adoptPending(f.root, f.env));
    expect(now().pending).toBeNull();
    expect(now().entries).toHaveLength(11);
  });

  it('left unreadable by a merge meanwhile: the same', async () => {
    const plan = await start();
    const said = message(await acting(rollback, writesJournal(plan), () => writeFileSync(at(JOURNAL_PATH), '<<<<<<< ours\n'), 2));
    expect(said).toBe(UNSETTLED(plan.digest));
    expect([text(JOURNAL_PATH), text(KIT)]).toEqual(['<<<<<<< ours\n', 'old\n']);
    nothingLeft();
  });

  it('while --adopt ends a pending apply it only lists: kept, and said after the list', async () => {
    const plan = await start();
    rmSync(pendingRecordPath(f.env)); // the record lost, and staging's copy of the steps with it
    rmSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')));
    let theirs = '';
    const said = message(await acting(() => adoptPending(f.root, f.env), writesJournal(plan), () => void (theirs = checkOut())));
    expect(said).toContain('izzy-ds keeps this folder, never deletes it, and no longer counts it as pending');
    expect(said).toContain(`; ${KEPT}`);
    expect(text(JOURNAL_PATH)).toBe(theirs);
    expect(recordLeft()).toBeUndefined();
  });
});

// Review 1 of #241: what an apply decides, it decides on one reading of the journal, and by what this user's record says.
describe('whose transaction, and what was done of it, with a changed journal', { timeout: SLOW }, () => {
  const readsJournal: Op = (op, a) => op === 'open' && a[0]!.endsWith(path.join('.izzy-ds', 'journal.json')) && !a[0]!.includes('staging');
  const savesJournal: Op = (op, a) => op === 'rename' && a.at(-1)!.endsWith(path.join('.izzy-ds', 'journal.json')) && !a.at(-1)!.includes('staging');

  // finding 4
  it('stopped, then a journal that lists the same plan as applied (a teammate applied it): refused, the copies stay, and --rollback undoes it', async () => {
    const plan = await make(create);
    await killed(plan);
    const theirs = checkOut({ entries: [entry(plan.digest)] });
    expect(await caught(applyPlan(f.root, applyOpts(f, plan)))).toMatchObject({ code: 'pending', message: expect.stringContaining(`the apply ${plan.digest} stopped before it finished`) });
    expect(text(backupPath(plan.digest, KIT))).toBe('old\n');
    await keepsAndNames(theirs);
  });
  it('stopped, and such a journal checked out right before any read of it: what the stopped apply did is never taken for applied', async () => {
    let n = 0;
    for (let reached = true; reached; ) {
      await dropFixture(f);
      f = await makeFixture();
      const plan = await make(create);
      await killed(plan);
      n += 1;
      let seen = 0;
      let result: unknown;
      await stopAt(scope(), null, async () => (result = await caught(applyPlan(f.root, applyOpts(f, plan)))), (op, a) => {
        if (readsJournal(op, a) && ++seen === n) checkOut({ entries: [entry(plan.digest)] });
        return false;
      });
      reached = seen >= n;
      if (!reached || (result as { status?: string }).status === 'applied') continue;
      await caught(rollback());
      expect(text(KIT), `before read ${n}: ${message(result)}`).toBe('old\n');
      nothingLeft(`before read ${n}`);
    }
    expect(n).toBeGreaterThan(2);
  });
  it('a rollback stopped part way, then a journal with the very entry the apply was committing: the rollback is finished, not the apply', async () => {
    const plan = await make(create);
    let begun = '';
    await acting(() => stopAt(scope(), { n: 2, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), savesJournal), (op, a) => writesJournal(plan)(op, a) && now().pending !== null, () => void (begun = text(JOURNAL_PATH)!)).catch(() => undefined);
    const committed = text(JOURNAL_PATH)!;
    expect(now()).toMatchObject({ pending: null, entries: [{ id: plan.digest }] });
    writeFileSync(at(JOURNAL_PATH), begun);
    expect((await stopAt(scope(), { n: 1, after: true }, rollback, (op, a) => op === 'rename' && a.at(-1)!.endsWith(path.join('izzy-ds', 'SKILL.md')) && !a.at(-1)!.includes('staging'))).stopped).toBe(true);
    writeFileSync(at(JOURNAL_PATH), committed);
    expect(await caught(applyPlan(f.root, applyOpts(f, plan)))).toMatchObject({ code: 'pending', message: expect.stringContaining(`the rollback of the apply ${plan.digest} stopped before it finished`) });
    await keepsAndNames(committed);
  });

  // finding 3
  it.each([[], [install]])("a file the same checkout brought, at a path the apply wrote: never written over; kept, and listed with its copy", async (...steps) => {
    const plan = await make(create, ...steps);
    let theirs = '';
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan)), writesJournal(plan), () => {
      theirs = checkOut();
      writeFileSync(at(KIT), 'theirs\n');
    }, 2);
    expect(err).toBeInstanceOf(ApplyError);
    expect(message(err)).toContain(`${KIT}: `);
    expect(message(err)).toContain(`${JOURNAL_PATH}: `);
    expect([text(KIT), text(JOURNAL_PATH)]).toEqual(['theirs\n', theirs]);
    const said = message(await caught(rollback()));
    expect(said).toContain(`${KIT}: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${backupPath(plan.digest, KIT)}`);
    expect(said).toContain(KEPT);
    expect([text(KIT), text(JOURNAL_PATH), text(backupPath(plan.digest, KIT))]).toEqual(['theirs\n', theirs, 'old\n']);
    expect(recordLeft()).toBeUndefined();
  });

  it('nothing changed: the rollback removes only its own journal, and says nothing of it', async () => {
    await killed(await make(create));
    const notes: string[] = [];
    expect(await caught(rollbackPending(f.root, f.env, { note: (n) => void notes.push(n) }))).toEqual([KIT, MANIFEST_PATH]);
    expect([notes, text(JOURNAL_PATH)]).toEqual([[], null]);
    nothingLeft();
  });

  // review 2, finding 1
  it.each([
    ['a file it brought too', []],
    ['a file it brought too', [install]],
    ['the journal alone', []],
  ])('checked out right before the commit (%s), and the journal put back before the rollback: strict all the same, and that journal is not written', async (what, steps) => {
    const plan = await make(create, ...steps);
    let begun = '';
    let back = 0;
    let commits = 0;
    const err = await acting(() => applyPlan(f.root, applyOpts(f, plan)), (op, a) => {
      if (writesJournal(plan)(op, a) && ++commits === 2) {
        begun = text(JOURNAL_PATH)!;
        checkOut();
        if (what !== 'the journal alone') writeFileSync(at(KIT), 'theirs\n');
      }
      // the record is marked first, before the rollback's own look at the journal
      return begun !== '' && op === 'rename' && a.at(-1)!.endsWith(path.join('izzy-ds', 'pending.json')) && ++back === 1;
    }, () => writeFileSync(at(JOURNAL_PATH), begun));
    expect(err).toBeInstanceOf(ApplyError);
    expect(text(KIT)).toBe(what === 'the journal alone' ? 'old\n' : 'theirs\n');
    expect(text(JOURNAL_PATH)).toBe(begun);
    expect(recordLeft()).toMatchObject({ id: plan.digest, rollingBack: true });
    if (what === 'the journal alone') {
      await staysPending(plan, err, begun);
      // the journal the apply had made goes with its pending mark: said as that, not as the list saved then has it
      const notes: string[] = [];
      expect(await caught(rollbackPending(f.root, f.env, { note: (n) => void notes.push(n) }))).toEqual([]);
      expect(notes).toEqual([REMOVED]);
      expect([text(KIT), text(JOURNAL_PATH)]).toEqual(['old\n', null]);
      return nothingLeft();
    }
    expect(message(err)).toContain(`${KIT}: `);
    const said = message(await caught(rollback()));
    expect(said).toContain(`${KIT}: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${backupPath(plan.digest, KIT)}`);
    expect(said).not.toContain(JOURNAL_PATH);
    expect([text(KIT), text(JOURNAL_PATH), text(backupPath(plan.digest, KIT))]).toEqual(['theirs\n', null, 'old\n']);
    expect(recordLeft()).toBeUndefined();
  });

  // review 2, finding 2
  it.each([
    ['fails', false],
    ['fails', true],
    ['succeeds', false],
    ['succeeds', true],
  ])('a file that a checkout during the command brought, at a path the apply wrote (the command %s; the journal put back after it: %s): not the command\'s, so never written over', async (how, back) => {
    const plan = await make(create, install);
    let journal = '';
    let begun = '';
    const { runner } = fakeRunner(() => {
      begun = text(JOURNAL_PATH)!;
      journal = checkOut();
      writeFileSync(at(KIT), 'theirs\n');
      return how === 'fails' ? 1 : 0;
    });
    const run = () => applyPlan(f.root, applyOpts(f, plan, { runner }));
    // put back once the failed apply marked its record
    const err = back ? await acting(run, (op, a) => begun !== '' && op === 'rename' && a.at(-1)!.endsWith(path.join('izzy-ds', 'pending.json')), () => writeFileSync(at(JOURNAL_PATH), (journal = begun))) : await caught(run());
    expect(text(KIT)).toBe('theirs\n');
    expect(err).toBeInstanceOf(ApplyError);
    expect(message(err)).toContain(`${KIT}: it doesn't hold what this apply wrote`);
    expect(text(JOURNAL_PATH)).toBe(journal);
    expect(message(await caught(rollback()))).toContain(`${KIT}: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${backupPath(plan.digest, KIT)}`);
    expect([text(KIT), text(JOURNAL_PATH), text(backupPath(plan.digest, KIT))]).toEqual(['theirs\n', back ? null : journal, 'old\n']);
    expect(recordLeft()).toBeUndefined();
  });
  it('no step runs after such a command: neither a later write nor a later command', async () => {
    const plan = await make(create, install, { ...create, path: OTHER, contents: 'later\n' }, install);
    let theirs = '';
    const { runner, calls } = fakeRunner(() => ((theirs = checkOut()), 0));
    let wrote = false;
    let err: unknown;
    await stopAt(scope(), null, async () => (err = await caught(applyPlan(f.root, applyOpts(f, plan, { runner })))), (op, a) => {
      wrote ||= op === 'rename' && a.at(-1)!.endsWith(path.join('playbooks', 'other.md'));
      return false;
    });
    expect([calls.length, wrote]).toEqual([1, false]);
    expect(message(err)).toBe(`step 2 failed: ${JOURNAL_PATH} changed since izzy-ds last read or wrote it; ${stays()}`);
    await staysPending(plan, err, theirs);
    await keepsAndNames(theirs);
  });
  it('stopped right after such a command: the same', async () => {
    const plan = await make(create, install);
    let theirs = '';
    const { runner } = fakeRunner(() => {
      theirs = checkOut();
      writeFileSync(at(KIT), 'theirs\n');
      return 0;
    });
    const saved: Op = (op, a) => theirs !== '' && op === 'rename' && a.at(-1)!.endsWith(path.join('izzy-ds', 'pending.json')); // the failed apply's mark
    expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner })), saved)).stopped).toBe(true);
    expect(message(await caught(rollback()))).toContain(`${KIT}: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${backupPath(plan.digest, KIT)}`);
    expect([text(KIT), text(JOURNAL_PATH)]).toEqual(['theirs\n', theirs]);
  });
  it('no checkout: what a failed command changed is put back with the rest, and the whole tree is as before the apply', async () => {
    const plan = await make(create, install);
    const tree = () => Object.fromEntries((readdirSync(f.root, { recursive: true, encoding: 'utf8' }) as string[]).filter((n) => statSync(path.join(f.root, n)).isFile()).sort().map((n) => [n, readFileSync(path.join(f.root, n), 'utf8')]));
    const before = tree();
    const { runner } = fakeRunner(() => {
      writeFileSync(at(KIT), 'by the command\n');
      writeFileSync(at('package-lock.json'), '{}\n');
      return 1;
    });
    expect(message(await caught(applyPlan(f.root, applyOpts(f, plan, { runner }))))).toBe(`step 2 failed: npm install exited with code 1; the plan was rolled back (restored ${KIT}, package-lock.json)`);
    expect(tree()).toEqual(before);
    nothingLeft();
  });

  // finding 9
  it.each(['right after the journal was marked', 'right before the first restore'])('a rollback stopped %s, then a journal that names the apply without the mark: never resumed', async (when) => {
    const plan = await make(create);
    await killed(plan);
    const { rollingBack: _none, ...unmarked } = now().pending as { id: string; rollingBack?: true };
    const restores: Op = (op, a) => op === 'open' && a[0]!.includes(path.join('skills', 'izzy-ds')) && !a[0]!.includes('staging') && a[1] !== 'r';
    const stop = when === 'right after the journal was marked' ? ([{ n: 1, after: true }, savesJournal] as const) : ([{ n: 1, after: false }, restores] as const);
    expect((await stopAt(scope(), stop[0], rollback, stop[1])).stopped).toBe(true);
    expect(now().pending).toHaveProperty('rollingBack', true);
    checkOut({ pending: unmarked });
    const err = await caught(applyPlan(f.root, applyOpts(f, plan)));
    expect(message(err)).toContain('Nothing was applied');
    expect(text(KIT)).toBe('old\n');
    expect(now()).toEqual({ version: 1, entries: [entry()], pending: null });
    nothingLeft();
  });

  // finding 11
  it('a pending of the same plan that another attempt began: not this one, so it is left byte for byte', async () => {
    const plan = await make(create);
    await killed(plan);
    const theirs = checkOut({ pending: { ...now().pending!, startedAt: '2026-10-30T08:00:00.000Z' } });
    expect(await caught(applyPlan(f.root, applyOpts(f, plan)))).toMatchObject({ code: 'pending' });
    expect([text(KIT), text(JOURNAL_PATH)]).toEqual(['new\n', theirs]);
    await keepsAndNames(theirs);
  });

  // review 2, finding 5
  it.each([['another attempt', '2026-10-30T08:00:00.000Z'], ['the same one', undefined]])("--adopt, this user's record lost, its staged copies beside a pending of %s: restored from only when that attempt made them", async (_whose, startedAt) => {
    const plan = await make(create);
    await killed(plan);
    rmSync(pendingRecordPath(f.env));
    const pending = now().pending!;
    checkOut({ pending: { ...pending, startedAt: startedAt ?? pending.startedAt } });
    const said = message(await caught(adoptPending(f.root, f.env)));
    expect([text(KIT), text(backupPath(plan.digest, KIT))]).toEqual(startedAt === undefined ? ['old\n', null] : ['new\n', 'old\n']);
    if (startedAt !== undefined) {
      expect(said).toBe(
        `.izzy-ds/staging/${plan.digest.slice('sha256:'.length)} holds copies from an apply (${plan.digest}) whose record of its steps doesn't match the journal's, so izzy-ds can't tell these files ` +
          `from team edits, and restored nothing: ${backupPath(plan.digest, KIT)} is ${KIT}'s version from before the apply; izzy-ds keeps this folder, never deletes it, and no longer counts it as pending`,
      );
    }
    expect(now()).toEqual({ version: 1, entries: [entry()], pending: null });
    expect(recordLeft()).toBeUndefined();
  });

  // finding 18
  it('a rollback stopped right before it ended `pending`, its list saved, then another journal: kept, and named', async () => {
    await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
    const plan = await make(create);
    await killed(plan);
    expect((await stopAt(scope(), { n: 2, after: false }, rollback, writesJournal(plan))).stopped).toBe(true);
    expect(recordLeft()).toMatchObject({ kept: [] });
    await keepsAndNames(checkOut());
  });

  it('a rollback stopped right before it dropped its record, an entry having been merged in beside its `pending`: the next one names no journal', async () => {
    const plan = await make(create);
    await killed(plan);
    mergeIn();
    const dropped: Op = (op, a) => op === 'unlink' && a[0]!.endsWith(path.join('izzy-ds', 'pending.json'));
    expect((await stopAt(scope(), { n: 1, after: false }, rollback, dropped)).stopped).toBe(true);
    expect(recordLeft()).toMatchObject({ kept: [] });
    expect(await caught(rollback())).toEqual([]);
    expect(now()).toEqual({ version: 1, entries: [entry()], pending: null });
    nothingLeft();
  });
  it('changed during a command, then put back as it was before the apply: the rollback ends, and that journal stays', async () => {
    const was = JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null });
    await writeRepoFile(f.root, JOURNAL_PATH, was);
    const plan = await make(create, install);
    const { runner } = fakeRunner(() => (checkOut(), 1));
    await caught(applyPlan(f.root, applyOpts(f, plan, { runner })));
    expect(recordLeft()).toMatchObject({ journal: sha256(was) });
    writeFileSync(at(JOURNAL_PATH), was);
    await caught(rollback());
    expect(text(JOURNAL_PATH)).toBe(was);
    nothingLeft();
  });

  // finding 12
  it.each(['', ' (no uid, as on Windows)'])("--adopt with this user's own stopped apply and someone's adoptable one in the journal%s: the own one is finished, the other needs a second command", async (uid) => {
    if (uid !== '') noUid();
    const plan = await make(create);
    await killed(plan);
    const theirs = checkOut({ pending: { ...now().pending!, id: OWN, backups: {} } });
    const notes: string[] = [];
    const adopt = () => adoptPending(f.root, f.env, { note: (n) => notes.push(n) });
    await keepsAndNames(theirs, adopt);
    expect(notes.join('\n')).toContain(OWN);
    expect(notes.join('\n')).toContain('apply --rollback --adopt');
    await caught(adopt());
    expect(now()).toEqual({ version: 1, entries: [entry()], pending: null });
    expect(text(KIT)).toBe('old\n');
  });
});

describe('a journal changed after a remove was applied', { timeout: SLOW }, () => {
  const start = async () => {
    await writeRepoFile(f.root, KIT, 'old\n');
    await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [KIT]: { digest: sha256('old\n'), source: null } }, blocks: {} });
    const plan = await planned(f, draft('remove', [{ kind: 'delete', path: KIT, digest: sha256('old\n'), description: 'retired' }], { drafted: await draftedState(f.root) }));
    return { plan, run: () => applyPlan(f.root, applyOpts(f, plan, { consented: true })) };
  };
  // what is said of a manifest that an earlier part of the clean-up deleted
  const DELETED = `; ${MANIFEST_PATH} is deleted already`;
  // review 2, finding 8: said from the journal that caused the refusal, and which files this run deleted or found gone
  const REFUSED = (id: string, files = '') =>
    `the remove ${id} was applied, but ${JOURNAL_PATH} changed since, ${BY}, so izzy-ds left it as it is${files}; ` +
    `run ${cliAt(f.root)} apply --rollback, which finishes the remove. It leaves ${JOURNAL_PATH} as it is and says what is left to do`;
  const UNLISTED = (id: string, files = '') =>
    `the clean-up of the remove ${id} stopped, because ${JOURNAL_PATH} changed meanwhile, ${BY}, and doesn't list that remove; izzy-ds left it as it is${files}; ` +
    `run ${cliAt(f.root)} apply --rollback, which undoes the remove as far as its copies are there. It leaves ${JOURNAL_PATH} as it is and lists what it couldn't put back`;
  const SWEPT = `; this run had deleted ${MANIFEST_PATH} and the copies from before the remove`;
  const GONE_BEFORE = `; ${MANIFEST_PATH} was gone already`;
  const ENDED = (id: string, left: string[]) => {
    const root = realpathSync.native(f.root);
    return (
      `the remove ${id} was applied, but ${JOURNAL_PATH} changed since, ${BY}, so izzy-ds kept ${left.join(' and ')} and finished the rest${left.includes(MANIFEST_PATH) ? '' : DELETED}. ` +
      `To finish the removal, delete ${left.map((rel) => shellWord(path.join(root, ...rel.split('/')))).join(' and ')} yourself; to set izzy-ds up again, do that first, then run ${cliAt(f.root)} init`
    );
  };
  // what the changed journal holds beside the remove's own entry
  const WAYS = { 'an entry before it': (own: { id: string }[]) => [entry(), ...own], 'an entry after it': (own: { id: string }[]) => [...own, entry()] };
  const stopped = async () => {
    const r = await start();
    const journaled: Op = (op, a) => op === 'rename' && a.at(-1)!.endsWith(path.join('.izzy-ds', 'journal.json')) && now().pending !== null;
    expect((await stopAt(scope(), { n: 1, after: true }, r.run, journaled)).stopped).toBe(true);
    expect(now().entries.map((e) => e.id)).toEqual([r.plan.digest]);
    return r;
  };

  it.each(Object.keys(WAYS) as (keyof typeof WAYS)[])('stopped after its commit, then %s: apply refuses, --rollback finishes; neither state file is deleted or written', async (way) => {
    const { plan, run } = await stopped();
    const manifest = text(MANIFEST_PATH);
    expect(manifest).not.toBeNull();
    const theirs = checkOut({ entries: WAYS[way](now().entries) });
    expect(message(await caught(run()))).toBe(REFUSED(plan.digest));
    if (way === 'an entry before it') expect(message(await caught(finishStoppedRemove(f.root, { env: f.env })))).toBe(REFUSED(plan.digest));
    // review 1, finding 16: a planning run and doctor, whatever entry is last
    expect(message(await caught(assertMayPlan(f.root, f.env)))).toBe(REFUSED(plan.digest));
    expect(message(await pendingRefusal(f.root, f.env, cliAt(f.root)))).toBe(REFUSED(plan.digest));
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH)]).toEqual([theirs, manifest]);
    expect(text(backupPath(plan.digest, KIT))).toBe('old\n');
    // the manifest changed with it: still the journal's refusal, since --rollback then finishes in one run
    const both = `${manifest!}\n`;
    writeFileSync(at(MANIFEST_PATH), both);
    if (way === 'an entry before it') expect(message(await caught(finishStoppedRemove(f.root, { env: f.env })))).toBe(REFUSED(plan.digest));
    expect(message(await caught(rollback()))).toBe(ENDED(plan.digest, [JOURNAL_PATH, MANIFEST_PATH]));
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH), text(KIT)]).toEqual([theirs, both, null]);
    nothingLeft();
  });

  it('stopped after its commit, then a journal that never heard of the remove: the remove is undone, and that journal kept and named', async () => {
    const { plan, run } = await stopped();
    const theirs = checkOut();
    expect(await caught(run())).toMatchObject({ code: 'pending', message: expect.stringContaining(`the apply ${plan.digest} stopped before it finished`) });
    await keepsAndNames(theirs);
    expect(JSON.parse(text(MANIFEST_PATH)!)).toMatchObject({ files: { [KIT]: { digest: sha256('old\n') } } });
  });

  // review 2, finding 3
  it('its rollback stopped part way, then the very journal the remove committed: the rollback is finished, never the remove', async () => {
    const { plan, run } = await stopped();
    const committed = text(JOURNAL_PATH)!;
    const manifest = text(MANIFEST_PATH);
    checkOut();
    expect((await stopAt(scope(), { n: 1, after: true }, rollback, (op, a) => op === 'rename' && a.at(-1)!.endsWith(path.join('izzy-ds', 'SKILL.md')) && !a.at(-1)!.includes('staging'))).stopped).toBe(true);
    expect(recordLeft()).toMatchObject({ rollingBack: true });
    writeFileSync(at(JOURNAL_PATH), committed);
    const unfinished = `the rollback of the apply ${plan.digest} stopped before it finished; run ${cliAt(f.root)} apply --rollback`;
    for (const go of [() => finishStoppedRemove(f.root, { env: f.env }), run, () => assertMayPlan(f.root, f.env)]) {
      expect(message(await caught(go()))).toBe(unfinished);
      expect([text(JOURNAL_PATH), text(MANIFEST_PATH), text(KIT), text(backupPath(plan.digest, KIT))]).toEqual([committed, manifest, 'old\n', 'old\n']);
    }
    expect(message(await pendingRefusal(f.root, f.env, cliAt(f.root)))).toBe(unfinished);
    await keepsAndNames(committed);
    expect(JSON.parse(text(MANIFEST_PATH)!)).toMatchObject({ files: { [KIT]: { digest: sha256('old\n') } } });
  });

  it("changed right before the manifest's delete is checked: neither is deleted, and the copies are there", async () => {
    const { plan, run } = await start();
    let theirs = '';
    let kept: string | null = null;
    const err = await looks(() => {
      theirs = checkOut({ entries: [entry(), ...now().entries] });
      kept = text(MANIFEST_PATH);
    }, run, 'manifest.json', async () => {
      await dropFixture(f);
      f = await makeFixture();
      await start();
    });
    expect(message(err)).toBe(REFUSED(plan.digest));
    expect(kept).not.toBeNull();
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH)]).toEqual([theirs, kept]);
    expect(text(backupPath(plan.digest, KIT))).toBe('old\n');
  });

  it.each(['still ends with it', 'never heard of it'])("changed once the manifest was deleted (it %s): kept, and --rollback says what is left", async (what) => {
    const { plan, run } = await start();
    let theirs = '';
    const act = () => void (theirs = checkOut(what === 'never heard of it' ? {} : { entries: [entry(), ...now().entries] }));
    // the last delete of the clean-up before the journal's own: plan.json
    const err = await acting(run, (op, a) => op === 'unlink' && a[0]!.endsWith(path.join('.izzy-ds', 'plan.json')), act);
    expect(message(err)).toBe((what === 'never heard of it' ? UNLISTED : REFUSED)(plan.digest, SWEPT));
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH)]).toEqual([theirs, null]);
    // finding 15: nothing but the journal's entry says that the remove was applied; without it, what can't be put back is listed
    const GONE = 'its copy from before the apply is gone; izzy-ds left it as it is';
    expect(message(await caught(rollback()))).toBe(what === 'never heard of it' ? `${FINISHED}${KIT}: ${GONE}. ${MANIFEST_PATH}: ${GONE}. ${KEPT}.` : ENDED(plan.digest, [JOURNAL_PATH]));
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH), text(KIT)]).toEqual([theirs, null, null]);
    nothingLeft();
  });

  it.skipIf(process.platform === 'win32')("a link put in the journal's place while its delete is checked: neither it nor what it leads to is touched, and what this run deleted is said", async () => {
    const { plan, run } = await start();
    let committed = '';
    const err = await looks(() => {
      committed = text(JOURNAL_PATH)!;
      renameSync(at(JOURNAL_PATH), at('elsewhere.json'));
      symlinkSync('../elsewhere.json', at(JOURNAL_PATH));
    }, run, 'journal.json', async () => {
      await dropFixture(f);
      f = await makeFixture();
      await start();
    });
    expect(message(err)).toBe(UNLISTED(plan.digest, SWEPT));
    expect([lstatSync(at(JOURNAL_PATH)).isSymbolicLink(), text('elsewhere.json')]).toEqual([true, committed]);
  });
  it('stopped right after it deleted the manifest, then an entry before its own: said as gone already, and --rollback finishes', async () => {
    const { plan, run } = await start();
    const manifestGone: Op = (op, a) => op === 'unlink' && a[0]!.endsWith(path.join('.izzy-ds', 'manifest.json'));
    expect((await stopAt(scope(), { n: 1, after: true }, run, manifestGone)).stopped).toBe(true);
    const theirs = checkOut({ entries: [entry(), ...now().entries] });
    for (const go of [run, () => finishStoppedRemove(f.root, { env: f.env }), () => assertMayPlan(f.root, f.env)]) expect(message(await caught(go()))).toBe(REFUSED(plan.digest, GONE_BEFORE));
    expect(message(await caught(rollback()))).toBe(ENDED(plan.digest, [JOURNAL_PATH]));
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH), text(KIT)]).toEqual([theirs, null, null]);
    nothingLeft();
  });

  // Review 1 of #241, finding 1: the journal is decided on and written over on one reading, so an entry that comes in between
  // two of its reads is no part of what the remove deletes.
  it('checked out right before any read of the journal: the entry is never deleted with it', async () => {
    let n = 0;
    for (let reached = true; reached; ) {
      await dropFixture(f);
      f = await makeFixture();
      await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
      const { run } = await start();
      n += 1;
      let seen = 0;
      await stopAt(scope(), null, () => caught(run()), (op, a) => {
        if (op === 'open' && a[0]!.endsWith(path.join('.izzy-ds', 'journal.json')) && !a[0]!.includes('staging') && ++seen === n) mergeIn();
        return false;
      });
      reached = seen >= n;
      if (reached) expect(now().entries, `before read ${n}`).toContainEqual(entry());
    }
    expect(n).toBeGreaterThan(4);
  });

  it('another journal, away for one read only: what the draft check accepts is what is deleted', async () => {
    let n = 0;
    for (let reached = true; reached; ) {
      await dropFixture(f);
      f = await makeFixture();
      const drafted = { entries: [entry(OWN)] };
      await writeRepoFile(f.root, JOURNAL_PATH, '{}');
      checkOut(drafted);
      const { run } = await start();
      const other = { entries: [entry(OWN), entry()] };
      checkOut(other);
      n += 1;
      let seen = 0;
      await stopAt(scope(), null, () => caught(run()), (op, a) => {
        if (op !== 'open' || !a[0]!.endsWith(path.join('.izzy-ds', 'journal.json')) || a[0]!.includes('staging')) return false;
        seen += 1;
        if (seen === n && now().pending === null) checkOut(drafted);
        else if (seen === n + 1 && now().pending === null) checkOut(other);
        return false;
      });
      reached = seen >= n + 1;
      if (reached) expect(now().entries, `away for read ${n}`).toContainEqual(entry());
    }
    expect(n).toBeGreaterThan(1);
  });
  it('stopped after its commit, and another plan put back: the remove is finished, then that plan is applied over what is left', async () => {
    const other = await planned(f, draft('init', [{ kind: 'create', path: 'docs/z.md', contents: 'z\n', owner: 'project' }]));
    const files = ['plan.json', 'plan.diff'].map((name) => [at(`.izzy-ds/${name}`), readFileSync(at(`.izzy-ds/${name}`), 'utf8')] as const);
    await stopped();
    for (const [file, was] of files) writeFileSync(file, was);
    expect(await caught(applyPlan(f.root, applyOpts(f, other)))).toMatchObject({ status: 'applied' });
    expect([text(KIT), text('docs/z.md'), now().entries.map((e) => e.id)]).toEqual([null, 'z\n', [other.digest]]);
  });

  // finding 2: a resumed remove deletes only the journal it was drafted for
  const before = { 'with an entry': [entry(OWN)], 'with none': null };
  const stoppedBefore = async (what: keyof typeof before, write: (j: object) => string = (j) => JSON.stringify(j)) => {
    if (before[what] !== null) await writeRepoFile(f.root, JOURNAL_PATH, write({ version: 1, entries: before[what], pending: null }));
    const r = await start();
    expect((await stopAt(scope(), { n: 2, after: false }, r.run, writesJournal(r.plan))).stopped).toBe(true);
    expect(now().pending).not.toBeNull();
    return r;
  };
  it.each(Object.keys(before) as (keyof typeof before)[])('stopped before its commit, a journal %s, another merged in beside its `pending`: apply refuses, deletes nothing, and --rollback undoes it', async (what) => {
    const { plan, run } = await stoppedBefore(what);
    const manifest = text(MANIFEST_PATH);
    const theirs = mergeIn();
    const err = await caught(run());
    expect(err).toMatchObject({ code: 'stale' });
    expect(message(err)).toBe(
      `${JOURNAL_PATH} changed while the remove was interrupted, ${BY}, and the remove would delete what it holds now; izzy-ds overwrote nothing in it; ` +
        `run ${cliAt(f.root)} apply --rollback, which takes out only the remove's own pending mark, then plan again`,
    );
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH)]).toEqual([theirs, manifest]);
    expect(recordLeft()).toMatchObject({ id: plan.digest });
    await caught(rollback());
    expect(now()).toEqual({ version: 1, entries: [...(before[what] ?? []), entry()], pending: null });
    expect(text(KIT)).toBe('old\n');
    expect(JSON.parse(text(MANIFEST_PATH)!)).toMatchObject({ files: { [KIT]: { digest: sha256('old\n') } } });
    nothingLeft();
  });
  it.each([
    ['formatted by hand', 'with an entry', (j: object) => JSON.stringify(j), false],
    ["as izzy-ds writes it, and begun by a version that staged no copy of it", 'with an entry', (j: object) => journalText(j as Journal), true],
    ['with none before it', 'with none', undefined, false],
  ] as const)('stopped before its commit, the journal unchanged (%s): the next apply finishes the remove', async (_, what, write, older) => {
    const { plan, run } = await stoppedBefore(what, write);
    const copy = at(backupPath(plan.digest, JOURNAL_PATH));
    expect(existsSync(copy)).toBe(what === 'with an entry');
    if (older) rmSync(copy);
    expect(await caught(run())).toMatchObject({ status: 'applied' });
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH), text(KIT)]).toEqual([null, null, null]);
    nothingLeft();
  });

  // finding 14: an entry of the remove's id, whatever else it holds, says that the remove was applied
  it.each(['alone', 'before another entry'])('stopped after its commit, a field of its own entry changed (%s): never undone, both state files kept and reported', async (where) => {
    const { plan, run } = await stopped();
    const manifest = text(MANIFEST_PATH);
    const edited = { ...(now().entries[0] as object), kitVersion: '9.9.9', id: plan.digest };
    const theirs = checkOut({ entries: where === 'alone' ? [edited] : [edited, entry()] });
    expect(message(await caught(run()))).toBe(REFUSED(plan.digest));
    if (where === 'alone') {
      expect(message(await caught(finishStoppedRemove(f.root, { env: f.env })))).toBe(REFUSED(plan.digest));
      expect(message(await caught(assertMayPlan(f.root, f.env)))).toBe(REFUSED(plan.digest));
    }
    expect(message(await caught(rollback()))).toBe(ENDED(plan.digest, [JOURNAL_PATH, MANIFEST_PATH]));
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH), text(KIT)]).toEqual([theirs, manifest, null]);
    nothingLeft();
  });

  // finding 15: with the copies gone, nothing says "applied" without the journal's entry, and each path is accounted for
  it.each(["another journal", "the journal from before it"])('stopped right before its commit, the copies deleted, then %s: each path that is not as before is listed as not restored', async (what) => {
    await writeRepoFile(f.root, JOURNAL_PATH, JSON.stringify({ version: 1, entries: [entry(OWN)], pending: null }));
    const was = text(JOURNAL_PATH)!;
    const { plan, run } = await start();
    expect((await stopAt(scope(), { n: 2, after: false }, run, writesJournal(plan))).stopped).toBe(true);
    expect(recordLeft()).toHaveProperty('removing');
    rmSync(at('.izzy-ds/staging'), { recursive: true });
    writeFileSync(at(JOURNAL_PATH), was);
    const theirs = what === 'another journal' ? checkOut() : was;
    const said = message(await caught(rollback()));
    expect(said).not.toContain('was applied');
    expect(said).toContain(FINISHED);
    expect(said).toContain(`${KIT}: `);
    expect(said).toContain(`${MANIFEST_PATH}: `);
    expect(said.includes(KEPT)).toBe(what === 'another journal');
    expect([text(JOURNAL_PATH), text(KIT)]).toEqual([theirs, null]);
    nothingLeft();
  });

  it('stopped right after it deleted the manifest, then a journal that never heard of it: the manifest is put back with the rest', async () => {
    const { run } = await start();
    const was = text(MANIFEST_PATH);
    const deletes: Op = (op, a) => op === 'unlink' && a[0]!.endsWith(path.join('.izzy-ds', 'manifest.json'));
    expect((await stopAt(scope(), { n: 1, after: true }, run, deletes)).stopped).toBe(true);
    expect(text(MANIFEST_PATH)).toBeNull();
    await keepsAndNames(checkOut());
    expect(text(MANIFEST_PATH)).toBe(was);
  });

  it.each(['its record has no digest of the journal before it', "staging's copy of it was edited, with the entry in both"])('stopped before its commit, %s: refused', async (what) => {
    const { plan, run } = await stoppedBefore('with an entry');
    if (what.startsWith('its record')) {
      const file = pendingRecordPath(f.env);
      writeFileSync(file, readFileSync(file, 'utf8').replace(/,?\s*"journal": ?"sha256:[0-9a-f]{64}"/, ''));
      expect(recordLeft()).not.toHaveProperty('journal');
    } else {
      mergeIn();
      writeFileSync(at(backupPath(plan.digest, JOURNAL_PATH)), JSON.stringify({ version: 1, entries: now().entries, pending: null }));
    }
    const there = text(JOURNAL_PATH);
    expect(await caught(run())).toMatchObject({ code: 'stale' });
    expect(text(JOURNAL_PATH)).toBe(there);
  });

  it('stopped after both its deletes, before its record was dropped: --rollback only drops the record', async () => {
    const { run } = await start();
    const last: Op = (op, a) => op === 'unlink' && a[0]!.endsWith(path.join('.izzy-ds', 'journal.json'));
    expect((await stopAt(scope(), { n: 1, after: true }, run, last)).stopped).toBe(true);
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH)]).toEqual([null, null]);
    expect(recordLeft()).toHaveProperty('removing');
    expect(await caught(rollback())).toEqual([]);
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH), text(KIT)]).toEqual([null, null, null]);
    nothingLeft();
  });

  // finding 5: a journal that is gone changed too, unless this process deleted it
  it('gone right before the manifest is deleted, or after a stop: the manifest is not deleted', async () => {
    const { plan, run } = await start();
    let kept: string | null = null;
    const err = await looks(() => {
      rmSync(at(JOURNAL_PATH));
      kept = text(MANIFEST_PATH);
    }, run, 'manifest.json', async () => {
      await dropFixture(f);
      f = await makeFixture();
      await start();
    });
    expect(message(err)).toBe(UNLISTED(plan.digest));
    expect(kept).not.toBeNull();
    expect([text(JOURNAL_PATH), text(MANIFEST_PATH)]).toEqual([null, kept]);
    expect(text(backupPath(plan.digest, KIT))).toBe('old\n');
  });
  it('stopped after its commit, then a branch without a journal: the manifest is not deleted, and --rollback undoes the remove', async () => {
    const { run } = await stopped();
    const manifest = text(MANIFEST_PATH);
    expect(manifest).not.toBeNull();
    rmSync(at(JOURNAL_PATH));
    expect(await caught(run())).toMatchObject({ code: 'pending' });
    expect(text(MANIFEST_PATH)).toBe(manifest);
    await caught(rollback());
    expect([text(JOURNAL_PATH), text(KIT)]).toEqual([null, 'old\n']);
    expect(JSON.parse(text(MANIFEST_PATH)!)).toMatchObject({ files: { [KIT]: { digest: sha256('old\n') } } });
    nothingLeft();
  });
});

it('the journal is never saved without its comparison: its type asks for one', () => {
  // @ts-expect-error a save with no comparison (held by tsc, not by a run)
  const save = () => saveJournal(f.root, { version: 1, entries: [], pending: null });
  expect(save).toBeTypeOf('function');
});

// Every call that stopAt hooks (the kill sweep's instrument: what the safe-fs layer opens, renames, deletes, makes or chmods; not its
// reads of what a path is, nor what goes through a file once open) of an apply with a command step, every 9th by default and all of them
// with IZZY_KILL_SWEEP=1, the calls on the journal itself at any stride: the comparisons are there. Skipped on Windows, as the
// kill sweep is. The one thing left open is asserted as such: a journal put there right before the rename that replaces it.
const STRIDE = process.env.IZZY_KILL_SWEEP === '1' ? 1 : 9;
describe.skipIf(process.platform === 'win32')('at every disk call of an apply with a command', () => {
  const LIMIT = 30 * 60_000;
  const fresh = async () => {
    await dropFixture(f);
    f = await makeFixture();
    return make(create, install);
  };
  const apply = (plan: Plan, code: number) => applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => code).runner }));
  // a call as every replay makes it: its operation and its path in the fixture, random names and digests out of it
  const named = (op: string, a: readonly string[]) => {
    let p = a.at(-1)!;
    if (op === 'open') p = a[0]!;
    for (const [dir, name] of [[realpathSync.native(f.root), 'ROOT'], [f.root, 'ROOT'], [realpathSync.native(f.home), 'HOME'], [f.home, 'HOME']] as const) if (p.startsWith(dir)) p = `${name}${p.slice(dir.length)}`;
    return `${op} ${p.replace(/[0-9a-f]{8,}(-[0-9a-f]+)*|\d{3,}/g, '#')}`;
  };
  const counted = async (code: number) => {
    const calls: string[] = [];
    const plan = await fresh();
    const names = [path.basename(JOURNAL_PATH), tempNameFor(plan.digest, 'file', JOURNAL_PATH)];
    const own = new Set<number>();
    const replaced = new Set<number>(); // the renames onto the journal, and its delete
    let ops = 0;
    const { rejected } = await stopAt(scope(), null, () => caught(apply(plan, code)), (op, a) => {
      ops += 1;
      calls.push(named(op, a));
      const to = a.at(-1)!;
      if (names.includes(path.basename(op === 'open' ? a[0]! : to)) && !to.includes('staging')) own.add(ops);
      if ((op === 'rename' || op === 'unlink') && path.basename(to) === names[0]) replaced.add(ops);
      return true; // counted, so stopAt says how many fail; it stops nowhere
    });
    expect(replaced.size).toBe(code === 0 ? 2 : 3);
    return { ops, own, replaced, calls, rejected };
  };

  it.each([
    ['succeeds', 0],
    ['fails', 1],
  ] as const)('a journal checked out right before the call, the command %s: never overwritten, but in the instant before a rename', { timeout: LIMIT }, async (_, code) => {
    const { ops, own, replaced, calls } = await counted(code);
    const ended = { pending: 0, begun: 0, applied: 0, open: 0 };
    for (let n = 1; n <= ops; n++) {
      if (n % STRIDE !== 0 && !own.has(n)) continue;
      const plan = await fresh();
      const point = `checked out before call ${n} of ${ops}`;
      let theirs = '';
      let met = '';
      const result = await acting(() => apply(plan, code), (op, a) => ((met = met === '' || theirs === '' ? named(op, a) : met), true), () => void (theirs = checkOut()), n);
      expect(met, point).toBe(calls[n - 1]);
      if (replaced.has(n)) {
        ended.open += 1;
        expect(text(JOURNAL_PATH), point).not.toBe(theirs);
      } else if (message(result).includes(stays())) {
        ended.pending += 1;
        await staysPending(plan, result, theirs, point);
        await keepsAndNames(theirs, rollback, point);
      } else if (result instanceof Error) {
        // not begun yet: refused with nothing pending, or read in by the begin, and the command failed
        ended.begun += 1;
        expect(now().entries, point).toContainEqual(entry());
        await caught(rollback());
        expect(now().entries, point).toContainEqual(entry());
        expect(text(KIT), point).toBe('old\n');
        nothingLeft(point);
      } else {
        // read in by the begin, or put there after the commit
        ended.applied += 1;
        expect(now().entries, point).toContainEqual(entry());
        expect(text(KIT), point).toBe('new\n');
        nothingLeft(point);
      }
    }
    console.info(`journal checked out, the command ${code === 0 ? 'succeeds' : 'fails'}: ${ops} calls, ${JSON.stringify(ended)}`);
    expect(ended.pending).toBeGreaterThan(5);
    expect(ended.open).toBe(replaced.size);
  });

  it('killed before or after the call, the journal checked out, applied again, rolled back: it is there whatever was applied', { timeout: LIMIT }, async () => {
    const { ops, own, calls, rejected } = await counted(0);
    let points = 0;
    const missed: string[] = [];
    let saidSo = 0;
    for (let n = 1; n <= ops; n++) {
      for (const after of [false, true]) {
        if ((2 * n + (after ? 1 : 0)) % STRIDE !== 0 && !own.has(n)) continue;
        const plan = await fresh();
        const point = `${after ? 'after' : 'before'} call ${n} of ${ops}`;
        let n2 = 0;
        let met = '';
        const { stopped } = await stopAt(scope(), { n, after }, () => apply(plan, 0), (op, a) => {
          if (++n2 === n) met = named(op, a);
          return true;
        });
        expect(met, point).toBe(calls[n - 1]);
        // a call that fails has no moment after it: any other point that isn't reached fails the sweep
        if (!stopped) {
          missed.push(`${after ? 'after' : 'before'} ${met}`);
          continue;
        }
        points += 1;
        const theirs = checkOut();
        const unfinished = recordLeft() !== undefined;
        const again = await caught(apply(plan, 0));
        if (unfinished) {
          expect(again, point).toMatchObject({ code: 'pending' });
          expect(text(JOURNAL_PATH), point).toBe(theirs);
        }
        const said = message(await caught(rollback()));
        if (unfinished) expect(text(JOURNAL_PATH), point).toBe(theirs);
        if (said.includes(KEPT)) saidSo += 1;
        expect(now().entries, point).toContainEqual(entry());
        expect(now().pending, point).toBeNull();
        nothingLeft(point);
      }
    }
    console.info(`killed, then the journal checked out: ${ops} calls, ${points} kill points, ${saidSo} named by --rollback`);
    expect(saidSo).toBeGreaterThan(5);
    // the calls that fail (the mkdir of a folder that is there): each is missed once, after it, and nothing else is
    expect(missed.filter((m) => !m.startsWith('after '))).toEqual([]);
    if (STRIDE === 1) expect(missed, `${rejected} calls fail`).toHaveLength(rejected);
    else expect(missed.length, missed.join(', ')).toBeLessThanOrEqual(rejected);
  });
});
