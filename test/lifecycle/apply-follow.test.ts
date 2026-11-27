import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { applyPlan, applyStepAt, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal, saveJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { followWays, locksOfStoppedRun, transcript, type Followed } from './helpers/follow.js';

// Task 3, round 17 (task-3-round17.md): the invariant behind rows 1 and 2. Every way out izzy-ds prints is one that can
// finish, for the user who reads it: following the printed ways out, as printed (helpers/follow.ts: `sh -c`, the CLI's
// `izzy-ds apply`), reaches a finished state (rolled back, or copies listed and nothing pending) in at most 6 hops, and no
// run is sent back to the run that sent it there. This runs the helper over the shapes the round-10 to round-17 suites set
// up (each named after its test), from `izzy-ds apply --rollback` as the user who meets it; no message says "by hand". The
// shapes that need another uid, root, sudo or ext4 are in apply-sudo.test.ts, as root. Every repo, folder, plan, record and
// file below is a test input.
// Round 18: only the describe whose walks spawn the CLI gets 180 s (below); the hooks make and drop a fixture (a git repo),
// with 60 s.
const HOOK = 60_000;
let f: Fixture;
let undo: () => void;
let reopen: (() => void)[] = [];
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
  reopen = [];
}, HOOK);
afterEach(async () => {
  undo();
  for (const r of reopen.splice(0).reverse()) r();
  await dropFixture(f);
}, HOOK);
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const me = process.getuid?.() ?? -1;
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' };
const at = (rel: string) => path.join(f.root, rel);
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const env = (name: string) => ({ XDG_CONFIG_HOME: path.join(f.home, name) });
const otherEnv = () => env('other');
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];

async function stopped(steps: ApplyStep[] = [editX, createA], n = 2, e: NodeJS.ProcessEnv = f.env): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned({ ...f, env: e }, draft('init', steps));
  await beginTransaction(f.root, plan, e);
  for (let i = 0; i < n; i++) await applyStepAt(f.root, plan, i, applyOpts({ ...f, env: e }, plan));
  return plan;
}
// rolled back: docs/x.md as it was, the created file and its folder gone
const rolledBack = () => expect([read('docs/x.md'), read('docs/new/a.md'), existsSync(at('docs/new'))]).toEqual(['x\n', null, false]);
// copies listed and kept: nothing changed in the repo, the copy of docs/x.md still there
const listedKept = (plan: Plan) => expect([read('docs/x.md'), read('docs/new/a.md'), read(backupPath(plan.digest, 'docs/x.md'))]).toEqual(['x2\n', 'a\n', 'x\n']);

interface Shape {
  name: string;
  // builds the shape; returns who meets it (its environment) and what the finished state must be
  // `recheck`: the environment the "nothing pending" check runs in, when the follower's own was refused (and replaced)
  build: () => Promise<{ env?: NodeJS.ProcessEnv; recheck?: NodeJS.ProcessEnv; done: () => void | Promise<void> }>;
}
const shapes: Shape[] = [
  // rounds 10 to 12: the owner, after a stop
  { name: 'r10: the owner, nothing lost', build: async () => (await stopped(), { done: rolledBack }) },
  { name: 'r10 row 1: the per-user record no longer holds the transaction', build: async () => (await stopped(), rmSync(pendingRecordPath(f.env)), { done: rolledBack }) },
  { name: 'r13 LR1: journal.json removed, the record holds it', build: async () => (await stopped(), rmSync(at(JOURNAL_PATH)), { done: rolledBack }) },
  {
    name: "r10 row 1 / r17 row 8 (E2): the journal's backups aren't the recorded ones",
    build: async () => {
      const plan = await stopped();
      const j = await loadJournal(f.root);
      await saveJournal(f.root, { ...j, pending: { ...j.pending!, backups: { ...j.pending!.backups, 'docs/x.md': null } } });
      return { done: () => listedKept(plan) };
    },
  },
  {
    name: 'r10 row 1: the staging folder is a link (remove the link, then re-run)',
    build: async () => {
      const plan = await stopped();
      renameSync(at(stagingDir(plan.digest)), path.join(f.home, 'aside'));
      symlinkSync(path.join(f.home, 'aside'), at(stagingDir(plan.digest)));
      return { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']) }; // its copy is gone: kept, listed; re-check 4, T1-2: the created file too
    },
  },
  {
    name: 'r10 row 1: the staging folder is a file (remove it, then re-run)',
    build: async () => {
      const plan = await stopped();
      rmSync(at(stagingDir(plan.digest)), { recursive: true });
      writeFileSync(at(stagingDir(plan.digest)), 'not a folder\n');
      return { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']) }; // re-check 4, T1-2: its checkpoint went with staging, so the created file is kept, listed
    },
  },
  {
    name: 'r10 row 1: a staged copy is a link',
    build: async () => {
      const plan = await stopped();
      rmSync(at(backupPath(plan.digest, 'docs/x.md')));
      writeFileSync(path.join(f.home, 'x-copy'), 'x\n');
      symlinkSync(path.join(f.home, 'x-copy'), at(backupPath(plan.digest, 'docs/x.md')));
      return { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', null]) };
    },
  },
  { name: 'r10 row 1: a staged copy edited', build: async () => { const plan = await stopped(); writeFileSync(at(backupPath(plan.digest, 'docs/x.md')), 'edited\n'); return { done: () => expect(read('docs/x.md')).toBe('x2\n') }; } },
  {
    name: 'r10 row 1: the per-user record is not a record izzy-ds wrote (delete it and re-run)',
    build: async () => (await stopped(), writeFileSync(pendingRecordPath(f.env), 'garbage\n', { mode: 0o600 }), { done: rolledBack }),
  },
  {
    name: 'r10 row 1: the per-user record is a link (delete it and re-run)',
    build: async () => {
      await stopped();
      renameSync(pendingRecordPath(f.env), path.join(f.home, 'record-aside'));
      symlinkSync(path.join(f.home, 'record-aside'), pendingRecordPath(f.env));
      return { done: rolledBack };
    },
  },
  {
    name: 'r10 row 1: the per-user folder is a link (replace it with a folder of your own)',
    build: async () => {
      await stopped();
      renameSync(userStateDir(f.env), path.join(f.home, 'state-aside'));
      symlinkSync(path.join(f.home, 'state-aside'), userStateDir(f.env));
      return { done: rolledBack };
    },
  },
  {
    name: 'r10 row 1 / r16 row 4: the per-user folder is a file (move it away)',
    build: async () => (await stopped(), rmSync(userStateDir(f.env), { recursive: true }), writeFileSync(userStateDir(f.env), 'a file\n'), { done: rolledBack }),
  },
  {
    name: "r10 row 1: the repo's apply lock is a link (delete it and re-run)",
    build: async () => {
      await stopped();
      writeFileSync(path.join(f.home, 'lock-target'), '');
      symlinkSync(path.join(f.home, 'lock-target'), applyLockPath(realpathSync.native(f.root), f.env));
      return { done: rolledBack };
    },
  },
  {
    name: "r10 row 1: the repo's apply lock has no owner record (delete it and re-run)",
    build: async () => (await stopped(), mkdirSync(applyLockPath(realpathSync.native(f.root), f.env)), { done: rolledBack }),
  },
  {
    name: "r11 row 3: a rollback stopped in its clean-up (its kept list recorded)",
    build: async () => {
      await saveJournal(f.root, { version: 1, entries: [], pending: null }); // a journal there before: the clean-up saves it
      const plan = await stopped();
      writeFileSync(at('docs/new/a.md'), 'a\nthe team adds a line\n'); // kept, as the team's
      const journalTemp = tempNameFor(plan.digest, 'file', JOURNAL_PATH);
      const r = await stopAt(scope(), { n: 2, after: false }, () => rollbackPending(f.root, f.env), (op, a) => op === 'open' && (a[0] ?? '').endsWith(`${path.sep}${journalTemp}`));
      expect(r.stopped).toBe(true);
      locksOfStoppedRun(userStateDir(f.env), f.root);
      return { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x\n', 'a\nthe team adds a line\n']) };
    },
  },
  {
    name: 'r12 row 2 (F2): a team edit, then staging deleted',
    build: async () => {
      const plan = await stopped();
      writeFileSync(at('docs/x.md'), 'x2\nTEAM\n');
      rmSync(at(stagingDir(plan.digest)), { recursive: true });
      return { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\nTEAM\n', 'a\n']) }; // re-check 4, T1-2: kept, listed
    },
  },
  // rounds 13 to 16: another run, a lost record, an unreadable folder
  { name: "r13 row 1(b): another per-user folder of this uid finds the owner's transaction", build: async () => (await stopped(), { env: otherEnv(), done: rolledBack }) },
  {
    name: "r13 row 2: another run, the journal's pending lost (from owner.json)",
    build: async () => (await stopped(), rmSync(at(JOURNAL_PATH)), { env: otherEnv(), done: rolledBack }),
  },
  {
    name: 'r13 / r15 P-lost-own: the recorded per-user folder missing (the transaction began elsewhere)',
    build: async () => (await stopped(undefined, 2, env('gone')), rmSync(path.join(f.home, 'gone'), { recursive: true }), { done: rolledBack }),
  },
  {
    name: 'r14 P-dbl: journal.json and owner.json lost; another run, then the owner',
    build: async () => {
      const plan = await stopped();
      rmSync(at(JOURNAL_PATH));
      rmSync(at(backupPath(plan.digest, '.izzy-ds/owner.json')));
      // another run lists the folder and keeps it; the owner's own record still holds the transaction, and finishes it
      return { env: otherEnv(), done: async () => (expect(await rollbackPending(f.root, f.env)).toEqual(['docs/new/a.md', 'docs/x.md']), rolledBack()) };
    },
  },
  {
    name: "r14 P-own: owner.json edited to name another folder; the owner's record wins",
    build: async () => {
      const plan = await stopped();
      const file = at(backupPath(plan.digest, '.izzy-ds/owner.json'));
      const o = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify({ ...o, stateDir: path.join(f.home, 'elsewhere', 'izzy-ds') }, null, 2));
      rmSync(at(JOURNAL_PATH));
      return { done: rolledBack };
    },
  },
  {
    name: "r14 R21: the recorded folder's parent is now a file (ENOTDIR)",
    build: async () => (await stopped(undefined, 2, env('a')), rmSync(path.join(f.home, 'a'), { recursive: true }), writeFileSync(path.join(f.home, 'a'), 'now a file\n'), { env: otherEnv(), done: rolledBack }),
  },
  {
    name: "r15 E6: the recorded folder's parent now a link to another folder",
    build: async () => {
      await stopped(undefined, 2, env('a'));
      renameSync(path.join(f.home, 'a'), path.join(f.home, 'a.moved'));
      mkdirSync(path.join(f.home, 'b', 'izzy-ds'), { recursive: true, mode: 0o700 });
      symlinkSync(path.join(f.home, 'b'), path.join(f.home, 'a'));
      return { env: env('a'), done: rolledBack };
    },
  },
  {
    name: 'r15 row 4 (N-2): stopped after the manifest save, the per-user folder lost',
    build: async () => {
      const D = '.claude/skills/izzy-ds';
      const OLD = 'old playbook\n';
      await writeRepoFile(f.root, `${D}/old.md`, OLD);
      await saveManifest(f.root, { version: 1, kit: '0.0.0', files: { [`${D}/old.md`]: { digest: sha256(OLD), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
      const before = read(MANIFEST_PATH);
      await writeRepoFile(f.root, 'docs/x.md', 'x\n');
      const plan = await planned(f, draft('update', [{ kind: 'delete', path: `${D}/old.md`, digest: sha256(OLD), description: 'retired' }, { kind: 'create', path: `${D}/new.md`, contents: 'new\n', owner: 'kit' }]));
      const r = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { consented: true })), (op, a) => op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', JOURNAL_PATH)) && existsSync(at(`${D}/new.md`)) && read(MANIFEST_PATH) !== before);
      expect(r.stopped).toBe(true);
      locksOfStoppedRun(userStateDir(f.env), f.root); // the checkout claim stays as a killed run leaves it (A1-2)
      rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
      return { done: () => expect([read(MANIFEST_PATH), read(`${D}/old.md`), existsSync(at(`${D}/new.md`))]).toEqual([before, OLD, false]) };
    },
  },
  {
    name: 'r16 Q2: team edits after the stop, the per-user folder lost',
    build: async () => {
      await stopped();
      writeFileSync(at('docs/x.md'), 'TEAM EDIT\n');
      writeFileSync(at('docs/new/a.md'), 'a\nTEAM\n');
      rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
      return { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['TEAM EDIT\n', 'a\nTEAM\n']) };
    },
  },
  {
    name: "r16 Q9: the team's link where the apply made docs/new, the per-user folder lost",
    build: async () => {
      await stopped();
      renameSync(at('docs/new'), at('docs/new-real'));
      symlinkSync('new-real', at('docs/new'));
      rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
      return { done: () => expect([read('docs/x.md'), read('docs/new-real/a.md')]).toEqual(['x\n', 'a\n']) };
    },
  },
  {
    name: "r16 N3: the journal's uid edited to another real user (1): the owner's record holds it",
    build: async () => {
      await stopped();
      const j = await loadJournal(f.root);
      await saveJournal(f.root, { ...j, pending: { ...j.pending!, uid: 1 } });
      return { done: rolledBack };
    },
  },
  {
    name: "r16 row 3: the recorded folder's parent now writable by any uid and not sticky (set a folder of your own)",
    build: async () => {
      await stopped();
      rmSync(pendingRecordPath(f.env));
      chmodSync(f.env.XDG_CONFIG_HOME!, 0o777);
      reopen.push(() => chmodSync(f.env.XDG_CONFIG_HOME!, 0o755));
      return { recheck: { XDG_CONFIG_HOME: tempDir('izzy-ds-fresh-', f.home) }, done: rolledBack };
    },
  },
  {
    name: 'r16 row 6: ~/.config at mode 000 (chmod, then --rollback)',
    build: async () => {
      await stopped();
      chmodSync(f.env.XDG_CONFIG_HOME!, 0o000);
      reopen.push(() => chmodSync(f.env.XDG_CONFIG_HOME!, 0o755));
      return { done: rolledBack };
    },
  },
  {
    name: 'r16 row 6: the per-user folder itself at mode 000, met from another folder',
    build: async () => {
      await stopped();
      chmodSync(userStateDir(f.env), 0o000);
      reopen.push(() => chmodSync(userStateDir(f.env), 0o700));
      return { env: otherEnv(), done: rolledBack };
    },
  },
  {
    name: 'r16: a journal that records no starter (from before round 13), its record lost',
    build: async () => {
      await stopped();
      rmSync(pendingRecordPath(f.env));
      const j = await loadJournal(f.root);
      const { uid: _u, user: _n, gid: _g, stateDir: _d, stateId: _i, ...older } = j.pending!;
      await saveJournal(f.root, { ...j, pending: older });
      return { done: rolledBack };
    },
  },
  {
    name: 'r16: a staging folder no record or owner.json claims (listed and kept)',
    build: async () => {
      const plan = await stopped();
      rmSync(pendingRecordPath(f.env));
      rmSync(at(JOURNAL_PATH));
      rmSync(at(backupPath(plan.digest, '.izzy-ds/owner.json')));
      return { done: () => listedKept(plan) };
    },
  },
  // round 17
  ...(['L1', 'L3', 'L4', 'L4b', 'L2'] as const).map(
    (v): Shape => ({
      name: `r17 row 1 ${v}`,
      build: async () => {
        const plan = await stopped();
        if (v === 'L4b') rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
        else rmSync(pendingRecordPath(f.env));
        const steps = at(backupPath(plan.digest, '.izzy-ds/transaction.json'));
        if (v === 'L1' || v === 'L2') rmSync(steps);
        if (v === 'L3') writeFileSync(steps, readFileSync(steps, 'utf8').replace(plan.digest, `sha256:${'e'.repeat(64)}`));
        if (v === 'L4' || v === 'L4b') rmSync(at(stagingDir(plan.digest)), { recursive: true });
        if (v === 'L2') {
          const j = await loadJournal(f.root);
          const { uid: _u, user: _n, gid: _g, stateDir: _d, stateId: _i, ...older } = j.pending!;
          await saveJournal(f.root, { ...j, pending: older });
        }
        return { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']) };
      },
    }),
  ),
  {
    name: "r17 row 2 (E1): this user's record holds another transaction",
    build: async () => {
      const plan = await stopped();
      const file = pendingRecordPath(f.env);
      writeFileSync(file, readFileSync(file, 'utf8').split(plan.digest).join(`sha256:${'d'.repeat(64)}`), { mode: 0o600 });
      return { done: rolledBack };
    },
  },
  ...(['the record deleted', 'the per-user folder gone'] as const).map(
    (lose): Shape => ({
      name: `r17 row 4 (RS-B): a run step rewrote docs/x.md, ${lose}`,
      build: async () => {
        await writeRepoFile(f.root, 'docs/x.md', 'x\n');
        const plan = await planned(f, draft('init', [editX, { kind: 'run', command: ['npm', 'install'], description: 'install' }, { kind: 'create', path: 'docs/y.md', contents: 'y\n', owner: 'project' }], { packageManager: 'npm' }));
        const runner = fakeRunner(() => (writeFileSync(at('docs/x.md'), 'x2\nnpm reformatted\n'), 0)).runner;
        const y = `${path.sep}docs${path.sep}${tempNameFor(plan.digest, 'file', 'docs/y.md')}`;
        expect((await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner })), (op, a) => op === 'open' && (a[0] ?? '').endsWith(y))).stopped).toBe(true);
        locksOfStoppedRun(userStateDir(f.env), f.root);
        if (lose === 'the record deleted') rmSync(pendingRecordPath(f.env));
        else rmSync(f.env.XDG_CONFIG_HOME!, { recursive: true });
        return { done: () => expect([read('docs/x.md'), read('docs/y.md')]).toEqual(['x\n', null]) };
      },
    }),
  ),
  ...(['F1', 'F2', 'F5', 'F6'] as const).map(
    (v): Shape => ({
      name: `r17 row 5 (${v}): a transaction.json izzy-ds never wrote`,
      build: async () => {
        await writeRepoFile(f.root, 'docs/team.md', 'the team file\n');
        const earlier = await planned(f, draft('init', [{ kind: 'create', path: 'docs/kit.md', contents: 'k\n', owner: 'kit' }]));
        expect(await applyPlan(f.root, applyOpts(f, earlier))).toMatchObject({ status: 'applied' });
        mkdirSync(at('docs/empty'));
        const hex = 'c'.repeat(64);
        mkdirSync(at(`.izzy-ds/staging/${hex}/.izzy-ds`), { recursive: true });
        const t: Record<string, unknown> = { version: 1, id: `sha256:${hex}`, startedAt: '2026-11-05T00:00:00.000Z', backups: {}, base: {}, manifest: null, folders: [], kit: [], journal: null, results: {}, modes: {} };
        if (v === 'F1') Object.assign(t, { backups: { 'docs/team.md': null }, base: { 'docs/team.md': null } });
        if (v === 'F2') {
          mkdirSync(at(`.izzy-ds/staging/${hex}/docs`));
          writeFileSync(at(`.izzy-ds/staging/${hex}/docs/team.md`), 'FORGED\n');
          Object.assign(t, { backups: { 'docs/team.md': `.izzy-ds/staging/${hex}/docs/team.md` }, base: { 'docs/team.md': sha256('FORGED\n') }, modes: { 'docs/team.md': 0o777 } });
        }
        if (v === 'F5') Object.assign(t, { folders: ['docs/empty'] });
        writeFileSync(at(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`), JSON.stringify(t, null, 2));
        return { done: () => expect([read('docs/team.md'), existsSync(at(MANIFEST_PATH)), existsSync(at('docs/empty'))]).toEqual(['the team file\n', true, true]) };
      },
    }),
  ),
  {
    name: 'r17 row 5 (Q1): the record gone and the journal lost (listed and kept)',
    build: async () => (await stopped(), rmSync(pendingRecordPath(f.env)), rmSync(at(JOURNAL_PATH)), { done: () => expect([read('docs/x.md'), read('docs/new/a.md')]).toEqual(['x2\n', 'a\n']) }),
  },
  {
    name: 'r17 row 5: transaction.json writable by any uid',
    build: async () => {
      const plan = await stopped();
      rmSync(pendingRecordPath(f.env));
      chmodSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')), 0o666);
      return { done: () => listedKept(plan) };
    },
  },
  {
    name: 'r17 row 7 (K2): stopped right after begin, record, journal and transaction.json lost',
    build: async () => {
      const plan = await stopped(undefined, 0);
      rmSync(pendingRecordPath(f.env));
      rmSync(at(JOURNAL_PATH));
      rmSync(at(backupPath(plan.digest, '.izzy-ds/transaction.json')));
      return { done: () => expect(read('docs/x.md')).toBe('x\n') };
    },
  },
];

// each walk spawns the CLI once per hop: no 5 s budget, under any load
describe.skipIf(!posix || me === 0)('the follow helper over every shape: each printed way out, followed as printed, finishes', { timeout: 180_000 }, () => {
  for (const shape of shapes) {
    it(shape.name, async () => {
      const s = await shape.build();
      const who = s.env ?? f.env;
      const t: Followed = await followWays(f.root, 'izzy-ds apply --rollback', { env: who, fresh: () => tempDir('izzy-ds-fresh-', f.home) });
      expect(t.end, transcript(t)).toBe('finished');
      expect(t.hops.filter((h) => /izzy-ds apply/.test(h.cmd)).length, transcript(t)).toBeLessThanOrEqual(6);
      expect(t.messages.filter((m) => /by hand/.test(m)), transcript(t)).toEqual([]);
      // finished: nothing pending for the one who followed it
      expect((await loadJournal(f.root)).pending, transcript(t)).toBeNull();
      const again = await followWays(f.root, 'izzy-ds apply --rollback', { env: s.recheck ?? who });
      expect(again.end, transcript(again)).toBe('finished');
      expect(again.hops[0]!.code, transcript(again)).toBe(0);
      await s.done();
    });
  }
});

// Round 18 (r17 review, finding 7): the helper itself. A walk it can't follow is never `finished`, and a way out a listing
// prints after another folder's message ('. ' on one line) is followed, on that folder. Each command is a test input: a
// shell line printing what izzy-ds would.
describe.skipIf(!posix)('round 18: the follow helper never calls an unfollowable walk finished', { timeout: 30_000 }, () => {
  it("the XDG refusal with no fresh folder to give: 'unfollowed', not finished", async () => {
    const t = await followWays(f.root, `echo 'izzy-ds apply: run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me} owns'; exit 2`, { env: f.env });
    expect(t.end, transcript(t)).toBe('unfollowed');
  });
  it("a listing's second folder, a link, after '. ' on the same line: that link is removed, the first folder left", async () => {
    mkdirSync(at('first'));
    symlinkSync(f.home, at('second'));
    const say = `if [ -L second ]; then echo 'izzy-ds apply: first is kept, never deleted, and no longer counted as pending. second is a symlink; izzy-ds keeps its staging copies only in a real folder: remove the link, then re-run'; exit 2; fi; echo done`;
    const t = await followWays(f.root, say, { env: f.env });
    expect([t.end, t.hops.length, t.hops[2]?.out], transcript(t)).toEqual(['finished', 3, 'done']);
    expect([existsSync(at('first')), existsSync(at('second'))]).toEqual([true, false]);
  });
});
