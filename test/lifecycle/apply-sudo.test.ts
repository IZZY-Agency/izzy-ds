import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { foreignOwned } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, planned, type Fixture } from './helpers/apply-fixture.js';

// Task 3, rounds 11 and 12 (task-3-round11.md, task-3-round12.md): izzy-ds run as root, with real root-owned files. These run
// only as root (the Linux container of the round's gate), with IZZY_SUDO_TEST_USER=<uid>:<gid> naming the developer's account
// (the container's `node`). The developer's runs are child processes (helpers/sudo-child.mjs) spawned with that uid and gid;
// a `sudo izzy-ds …` is that child run through a real `sudo` from the developer (the container gives node NOPASSWD sudo), with
// its default HOME reset to /root, or with HOME kept (`--preserve-env=HOME`); root's other runs are this process. Every repo,
// folder, plan and file below is a test input; root's own per-user folder under /root is removed afterwards. Each test spawns
// several children, each compiling the sources, so each describe allows two minutes.
const [uid, gid] = (process.env.IZZY_SUDO_TEST_USER ?? '').split(':').map(Number) as [number, number];
const asRoot = process.platform !== 'win32' && process.getuid?.() === 0 && Number.isInteger(uid) && Number.isInteger(gid) && uid > 0;
const realSudo = asRoot && spawnSync('sudo', ['-n', 'true'], { uid, gid }).status === 0;
const child = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers/sudo-child.mjs');
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' };
const createNested: ApplyStep = { kind: 'create', path: 'docs/new/sub/a.md', contents: 'a\n', owner: 'project' };
const ROOT_STATE = '/root/.config/izzy-ds'; // where a `sudo izzy-ds` with HOME reset keeps root's records
let rootStateWasThere = true;
beforeAll(() => {
  rootStateWasThere = existsSync(ROOT_STATE);
});
afterAll(() => {
  if (asRoot && !rootStateWasThere) rmSync(ROOT_STATE, { recursive: true, force: true });
});

interface Setup {
  g: Fixture; // root's view: the repo, and the developer's per-user folder
  dir: string; // the developer's per-user izzy-ds folder
}
// A repo holding docs/x.md and a home folder, both the developer's (unless `owned` is false: then all root's).
function setup(owned = true): Setup {
  const top = tempDir('izzy-ds-sudo-');
  const root = path.join(top, 'repo');
  const home = path.join(top, 'home');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/x.md'), 'x\n');
  mkdirSync(path.join(home, '.config'), { recursive: true });
  if (owned) chown(top, `${uid}:${gid}`);
  const g: Fixture = { root: realpathSync(root), home, env: { XDG_CONFIG_HOME: path.join(home, '.config') } };
  return { g, dir: path.join(home, '.config', 'izzy-ds') };
}
function chown(p: string, owner: string): void {
  const r = spawnSync('chown', ['-R', owner, p], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}
// everything under `p` readable and writable by every uid (a shared checkout another uid works in, as in X8)
function chmodTree(p: string): void {
  const r = spawnSync('chmod', ['-R', 'a+rwX', p], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}
type Out = { ok?: unknown; error?: string };
interface Run {
  steps?: ApplyStep[];
  killed?: number;
  xdg?: string | null; // null: the environment as it comes
  as?: { uid: number; gid: number; home: string };
  sudo?: 'reset' | 'kept' | 'to-developer'; // a real sudo: from the developer to root (HOME reset or kept), or from root to the developer
}
// One izzy-ds run in a child process: as the developer (default), as another uid, or through a real sudo.
function run(s: Setup, step: 'plan' | 'apply' | 'rollback' | 'killed', o: Run = {}): Out {
  const xdg = o.xdg === undefined ? s.g.env.XDG_CONFIG_HOME : o.xdg;
  const payload = JSON.stringify({ step, root: s.g.root, ...(xdg === null ? {} : { xdg }), draft: draft('init', o.steps ?? []), killed: o.killed ?? 0 });
  const node = [process.execPath, '--experimental-transform-types', '--no-warnings', child, payload];
  const who = o.as ?? { uid, gid, home: s.g.home };
  const argv =
    o.sudo === 'reset' ? ['sudo', '-n', ...node] : o.sudo === 'kept' ? ['sudo', '-n', '--preserve-env=HOME', ...node] : o.sudo === 'to-developer' ? ['sudo', '-n', '-u', `#${uid}`, ...node] : node;
  const r = spawnSync(argv[0]!, argv.slice(1), {
    ...(o.sudo === 'to-developer' ? {} : { uid: who.uid, gid: who.gid }),
    env: { PATH: process.env.PATH, HOME: who.home },
    cwd: who.home,
    encoding: 'utf8',
  });
  expect(r.status, `${r.stderr}${r.stdout}`).toBe(0);
  return JSON.parse(r.stdout) as Out;
}
// The way out a refusal names, run exactly as printed, as root (this process is root, so `sudo` is dropped), through sh.
function follow(message: string): void {
  const m = /\(sudo (chown -R .*)\), then run the command again$/.exec(message);
  expect(m, message).not.toBeNull();
  const r = spawnSync('sh', ['-c', m![1]!], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}
const read = (s: Setup, rel: string) => readFileSync(path.join(s.g.root, rel), 'utf8');
const ownerOf = (p: string) => lstatSync(p).uid;
const pendingOf = async (s: Setup) => (await loadJournal(s.g.root)).pending as { id: string; uid?: number; stateDir?: string } | null;
const asRootRefusal = (p: string, owner: number, sudo: boolean) =>
  sudo
    ? `izzy-ds is running as root (under sudo?) but ${p} belongs to uid ${owner}; run izzy-ds as that user, without sudo`
    : `izzy-ds is running as root but ${p} belongs to uid ${owner}; run izzy-ds as uid ${owner} with HOME set (in a container: docker run --user ${owner}, ` +
      "or the job's user setting), so the files it writes stay that user's";
// Round 13, row 1(b): the refusal for a run that isn't the transaction's owner. `subject`: the journal, or the staging folder
// (its `pending` lost); `dir`: the per-user folder the transaction recorded; `way`: its way out, or null when that folder
// isn't here (only "finish it there").
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
const IN_JOURNAL = `${JOURNAL_PATH} records an apply in progress`;
const inStaging = (id: string) => `${stagingDir(id)} holds an apply in progress`;
const notYours = (subject: string, id: string, owner: number, dir: string, way: string | null) =>
  `${subject} (${id}) that ${owner === 0 ? 'root' : `uid ${owner}`} began, with its record in ${dir}${way === null ? ", which isn't here" : ''}; izzy-ds finishes a ` +
  `transaction only as the uid that began it, from that record, so nothing was changed: ${way === null ? ELSEWHERE : `${way}; ${ELSEWHERE}`}`;
const viaXdg = (prefix: string, dir: string) => `run ${prefix}env XDG_CONFIG_HOME=${path.dirname(dir)} izzy-ds apply --rollback`;
// The way out as printed, run through sh by `from` (the developer by default): its `sudo` (with -n, and HOME kept or reset as
// the test says) and its `env XDG_CONFIG_HOME=…`, with `izzy-ds apply --rollback` as this child's --rollback.
const WAY = /: run (sudo (?:-u '#\d+' )?)?env XDG_CONFIG_HOME=('(?:[^']|'\\'')*'|\S+) izzy-ds apply --rollback; if izzy-ds ran in a container or on another machine, finish it there$/;
const shq = (w: string) => `'${w.replace(/'/g, `'\\''`)}'`;
function followWay(s: Setup, said: string, home: 'reset' | 'kept', from = { uid, gid, home: s.g.home }): Out {
  const m = WAY.exec(said);
  expect(m, said).not.toBeNull();
  const sudo = m![1] === undefined ? '' : `${m![1].trimEnd().replace(/^sudo/, 'sudo -n')}${home === 'kept' ? ' --preserve-env=HOME' : ''} `;
  const node = [process.execPath, '--experimental-transform-types', '--no-warnings', child, JSON.stringify({ step: 'rollback', root: s.g.root })].map(shq).join(' ');
  const r = spawnSync('sh', ['-c', `${sudo}env XDG_CONFIG_HOME=${m![2]} ${node}`], { uid: from.uid, gid: from.gid, env: { PATH: process.env.PATH, HOME: from.home }, cwd: from.home, encoding: 'utf8' });
  expect(r.status, `${r.stderr}${r.stdout}`).toBe(0);
  return JSON.parse(r.stdout) as Out;
}
const ownerAndGroup = (p: string) => [lstatSync(p).uid, lstatSync(p).gid];
const appliedN = (n: number) => ({ ok: { status: 'applied', applied: n, conflicts: [], ran: [], next: [] } });

describe.runIf(realSudo)('row 1(a): root never starts work in a repo another uid owns (a real sudo)', { timeout: 120_000 }, () => {
  for (const home of ['reset', 'kept'] as const) {
    it(`sudo izzy-ds init and sudo izzy-ds apply over the developer's repo (HOME ${home}) are refused before writing; the developer's own run then succeeds`, async () => {
      const s = setup();
      const refusal = asRootRefusal(s.g.root, uid, true);
      expect(run(s, 'plan', { steps: [editX, createA], sudo: home, xdg: null })).toEqual({ error: refusal });
      expect(existsSync(path.join(s.g.root, '.izzy-ds'))).toBe(false);
      expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
      expect(run(s, 'apply', { sudo: home, xdg: null })).toEqual({ error: refusal });
      expect(run(s, 'rollback', { sudo: home, xdg: null })).toEqual({ error: refusal });
      expect(read(s, 'docs/x.md')).toBe('x\n');
      expect(existsSync(path.join(s.g.root, JOURNAL_PATH))).toBe(false);
      expect(run(s, 'apply')).toEqual(appliedN(2));
      expect(await foreignOwned(s.g.root, uid, true)).toBeNull();
    });
  }
});

describe.runIf(realSudo)("rounds 12 and 13, row 1(b): a transaction root began is finished only by root, from its record; the developer is told the way out, never a chown", { timeout: 300_000 }, () => {
  for (const killed of [1, 2]) {
    for (const home of ['reset', 'kept'] as const) {
      it(`X1: a sudo apply (HOME reset) killed after ${killed} step(s); the way out, followed with sudo keeping HOME ${home === 'kept' ? 'as macOS does' : 'reset'}, finishes and the repo stays the developer's`, async () => {
        const s = setup();
        expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
        // the internal begin and steps, as root through the real sudo (HOME reset): a killed `sudo izzy-ds apply`
        expect(run(s, 'killed', { killed, sudo: 'reset', xdg: null }).ok).toBe(`stopped after ${killed} step(s)`);
        const pending = (await pendingOf(s))!;
        expect([pending.uid, pending.stateDir]).toEqual([0, ROOT_STATE]);
        const refusal = notYours(IN_JOURNAL, pending.id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE));
        expect(run(s, 'rollback')).toEqual({ error: refusal });
        expect(run(s, 'apply')).toEqual({ error: refusal });
        expect(run(s, 'plan', { steps: [editX], })).toEqual({ error: refusal });
        // a plain `sudo izzy-ds apply --rollback` with HOME kept finds another per-user folder: the same way out, no loop
        expect(run(s, 'rollback', { sudo: 'kept', xdg: null })).toEqual({ error: refusal });
        expect(read(s, 'docs/x.md')).toBe('x2\n'); // nothing changed
        expect(await foreignOwned(s.g.home, uid, true)).toBeNull(); // nor anything of root's made in the developer's HOME
        const done = followWay(s, refusal, home);
        expect([...(done.ok as string[])].sort()).toEqual(killed === 2 ? ['docs/new/a.md', 'docs/x.md'] : ['docs/x.md']);
        expect(read(s, 'docs/x.md')).toBe('x\n');
        expect(ownerAndGroup(path.join(s.g.root, 'docs/x.md'))).toEqual([uid, gid]);
        expect(existsSync(path.join(s.g.root, 'docs/new'))).toBe(false);
        expect(await pendingOf(s)).toBeNull();
        expect(await foreignOwned(s.g.root, uid, true)).toBeNull(); // nothing in the repo is root's
        expect(existsSync(s.dir) ? lstatSync(s.dir).uid : uid).toBe(uid); // no root-owned per-user folder in the developer's HOME
        expect(run(s, 'apply')).toEqual(appliedN(2)); // and the developer's own apply then works
      });
    }
  }

  it("P-u: root's apply (its own HOME, no sudo) killed; the developer, by `sudo -u` or plainly, is told the way out to root's record; root then finishes", async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    const rootHome = path.join(path.dirname(s.g.root), 'root-home');
    mkdirSync(path.join(rootHome, '.config'), { recursive: true });
    const rootEnv = { XDG_CONFIG_HOME: path.join(rootHome, '.config') };
    const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
    await beginTransaction(s.g.root, plan, rootEnv);
    await applyStepAt(s.g.root, plan, 0, applyOpts({ ...s.g, env: rootEnv }, plan));
    const dir = path.join(rootHome, '.config', 'izzy-ds');
    const refusal = notYours(IN_JOURNAL, plan.digest, 0, dir, viaXdg('sudo ', dir));
    expect(run(s, 'rollback', { sudo: 'to-developer', xdg: null })).toEqual({ error: refusal });
    expect(run(s, 'rollback')).toEqual({ error: refusal });
    expect(await rollbackPending(s.g.root, rootEnv)).toEqual(['docs/x.md']);
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(ownerOf(path.join(s.g.root, 'docs/x.md'))).toBe(uid);
  });

  it('P-u, nothing pending: `sudo -u` the developer over a root-owned entry gets the chown, not a message for root (row 4)', async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX] }).ok).toMatch(/^sha256:/);
    const file = path.join(s.g.root, '.izzy-ds/plan.json');
    chown(file, '0:0');
    const state = path.join(s.g.root, '.izzy-ds');
    expect(run(s, 'apply', { sudo: 'to-developer', xdg: s.g.env.XDG_CONFIG_HOME })).toEqual({
      error: `${file} is owned by another user (uid 0), as a run under sudo leaves it; izzy-ds changes only what you own: make it yours (sudo chown -R ${uid} ${state}), then run the command again`,
    });
  });

  for (const devFolder of [false, true]) {
    it(`X2${devFolder ? 'b' : ''}, the Docker Desktop shape: root began in a container whose records this machine lacks${devFolder ? ' (the developer has a per-user folder)' : ''}: only "finish it there", from every run; finishing there works`, async () => {
      const s = setup();
      if (devFolder) {
        mkdirSync(s.dir, { mode: 0o700 });
        chown(s.dir, `${uid}:${gid}`);
      }
      expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
      if (!devFolder) rmSync(s.dir, { recursive: true }); // the reviewer's X2: the developer has no per-user folder here
      const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
      // in the container: the bind-mounted checkout reads as root's, and root's records are in the container's own HOME
      const ctr = tempDir('izzy-ds-ctr-');
      const ctrEnv = { XDG_CONFIG_HOME: path.join(ctr, '.config') };
      const dir = path.join(realpathSync(ctr), '.config', 'izzy-ds');
      chown(s.g.root, '0:0');
      await beginTransaction(s.g.root, plan, ctrEnv);
      for (const i of [0, 1]) await applyStepAt(s.g.root, plan, i, applyOpts({ ...s.g, env: ctrEnv }, plan));
      // on the host: the checkout is the developer's, and the container's HOME isn't here
      const away = tempDir('izzy-ds-ctr-away-');
      rmSync(away, { recursive: true });
      renameSync(ctr, away);
      chown(s.g.root, `${uid}:${gid}`);
      const refusal = notYours(IN_JOURNAL, plan.digest, 0, dir, null);
      expect(run(s, 'rollback')).toEqual({ error: refusal });
      expect(run(s, 'apply')).toEqual({ error: refusal });
      expect(run(s, 'plan', { steps: [editX] })).toEqual({ error: refusal });
      expect(run(s, 'rollback', { sudo: 'kept', xdg: null })).toEqual({ error: refusal });
      expect(run(s, 'rollback', { sudo: 'reset', xdg: null })).toEqual({ error: refusal });
      expect(read(s, 'docs/x.md')).toBe('x2\n');
      expect(existsSync(s.dir) ? ownerAndGroup(s.dir) : null).toEqual(devFolder ? [uid, gid] : null); // nothing made in the developer's HOME
      expect(await foreignOwned(path.join(s.g.home, '.config'), uid, true)).toBeNull();
      // there: the container again, its HOME back and the checkout root's as it sees it
      renameSync(away, ctr);
      chown(s.g.root, '0:0');
      expect([...(await rollbackPending(s.g.root, ctrEnv))].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
      chown(s.g.root, `${uid}:${gid}`);
      expect(read(s, 'docs/x.md')).toBe('x\n');
      expect(await pendingOf(s)).toBeNull();
      rmSync(ctr, { recursive: true, force: true });
    });
  }

  for (const home of ['reset', 'kept'] as const) {
    it(`X3 (M-1): root's transaction, its journal lost: the developer is told the way out from owner.json, never a chown; the copy stays; followed (HOME ${home}), it finishes`, async () => {
      const s = setup();
      expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null }).ok).toBe('stopped after 2 step(s)');
      const id = (await pendingOf(s))!.id;
      rmSync(path.join(s.g.root, JOURNAL_PATH)); // git clean: the apply created journal.json
      const refusal = notYours(inStaging(id), id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE));
      expect(run(s, 'rollback')).toEqual({ error: refusal });
      expect(run(s, 'apply')).toEqual({ error: refusal });
      expect(run(s, 'plan', { steps: [editX] })).toEqual({ error: refusal });
      expect(read(s, `${stagingDir(id)}/docs/x.md`)).toBe('x\n'); // never swept
      const done = followWay(s, refusal, home);
      expect([...(done.ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
      expect(read(s, 'docs/x.md')).toBe('x\n');
      expect(ownerAndGroup(path.join(s.g.root, 'docs/x.md'))).toEqual([uid, gid]);
      expect(existsSync(path.join(s.g.root, '.izzy-ds/staging'))).toBe(false);
      expect(await foreignOwned(s.g.root, uid, true)).toBeNull();
      const records = path.join(ROOT_STATE, 'pending.json');
      expect(existsSync(records) ? readFileSync(records, 'utf8').includes(s.g.root) : false).toBe(false); // root's record dropped
      expect(run(s, 'rollback')).toEqual({ ok: [] });
    });
  }

  for (const before13 of [false, true]) {
    it(`X4 (N-1): root's own --rollback keeps a team edit${before13 ? ' (staging from before round 13: no owner.json)' : ''}: the kept staging folder is the developer's, who deletes it as told`, async () => {
      const s = setup();
      expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null }).ok).toBe('stopped after 2 step(s)');
      const id = (await pendingOf(s))!.id;
      if (before13) rmSync(path.join(s.g.root, stagingDir(id), '.izzy-ds'), { recursive: true });
      const asDeveloper = (cmd: string) => spawnSync('sh', ['-c', cmd], { uid, gid, encoding: 'utf8' });
      expect(asDeveloper(`printf 'x2\\nTEAM EDIT\\n' > '${s.g.root}/docs/x.md'`).status).toBe(0);
      const rb = run(s, 'rollback', { sudo: 'reset', xdg: null });
      expect(rb.error).toMatch(new RegExp(`Delete ${stagingDir(id)} once you no longer need it\\.$`));
      const staging = path.join(s.g.root, '.izzy-ds/staging');
      expect(await foreignOwned(staging, uid, true)).toBeNull(); // copies, owner.json and kept.txt, and their folders
      expect(ownerAndGroup(path.join(s.g.root, stagingDir(id), '.izzy-ds/kept.txt'))).toEqual([uid, gid]);
      const del = asDeveloper(`rm -rf '${path.join(s.g.root, stagingDir(id))}'`);
      expect([del.status, del.stderr]).toEqual([0, '']);
      expect(read(s, 'docs/x.md')).toBe('x2\nTEAM EDIT\n');
      expect(await foreignOwned(s.g.root, uid, true)).toBeNull();
    });
  }

  for (const home of ['reset', 'kept'] as const) {
    it(`X8: another uid (1001) began it: the way out is sudo -u '#1001' with its XDG_CONFIG_HOME, never a chown; followed (HOME ${home}), it finishes`, async () => {
      const s = setup();
      chmodTree(path.dirname(s.g.root));
      const other = { uid: 1001, gid: 1001, home: path.join(path.dirname(s.g.root), 'other-home') };
      mkdirSync(other.home);
      chown(other.home, '1001:1001');
      const otherXdg = path.join(other.home, '.config');
      expect(run(s, 'plan', { steps: [editX, createA], as: other, xdg: otherXdg }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, as: other, xdg: otherXdg }).ok).toBe('stopped after 2 step(s)');
      chmodTree(s.g.root);
      mkdirSync(s.dir, { mode: 0o700 });
      writeFileSync(path.join(s.dir, 'marker'), "the developer's own record\n");
      chown(path.join(s.g.home, '.config'), `${uid}:${gid}`);
      const dir = path.join(realpathSync(otherXdg), 'izzy-ds');
      const id = (await pendingOf(s))!.id;
      const refusal = notYours(IN_JOURNAL, id, 1001, dir, viaXdg("sudo -u '#1001' ", dir));
      expect(run(s, 'rollback')).toEqual({ error: refusal });
      expect(run(s, 'apply')).toEqual({ error: refusal });
      // 1001's own run with the developer's HOME (sudo -u keeps it): its own uid, another per-user folder; no sudo named
      expect(run(s, 'rollback', { as: { ...other, home: s.g.home }, xdg: null })).toEqual({ error: notYours(IN_JOURNAL, id, 1001, dir, viaXdg('', dir)) });
      const done = followWay(s, refusal, home);
      expect([...(done.ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
      expect(read(s, 'docs/x.md')).toBe('x\n');
      expect(await pendingOf(s)).toBeNull();
      // the developer's per-user folder is as it was: theirs, with their record
      expect([ownerAndGroup(s.dir), readFileSync(path.join(s.dir, 'marker'), 'utf8')]).toEqual([[uid, gid], "the developer's own record\n"]);
    });
  }

  it("MA1: root over the developer's own transaction is refused, told sudo -u the developer; followed from root, it finishes", async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2 }).ok).toBe('stopped after 2 step(s)');
    const id = (await pendingOf(s))!.id;
    const refusal = notYours(IN_JOURNAL, id, uid, s.dir, viaXdg(`sudo -u '#${uid}' `, s.dir));
    const before = readFileSync(path.join(s.g.root, 'docs/x.md'), 'utf8');
    expect(run(s, 'rollback', { sudo: 'reset', xdg: null })).toEqual({ error: refusal });
    expect(run(s, 'apply', { sudo: 'reset', xdg: null })).toEqual({ error: refusal });
    expect(await rollbackPending(s.g.root, { XDG_CONFIG_HOME: '/root/.config' }).catch((e: Error) => e.message)).toBe(refusal);
    expect(read(s, 'docs/x.md')).toBe(before);
    const done = followWay(s, refusal, 'reset', { uid: 0, gid: 0, home: '/' });
    expect([...(done.ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect(read(s, 'docs/x.md')).toBe('x\n');
  });

  it("N1i: root under sudo with its own uid but another per-user folder (HOME kept) is told sudo with root's XDG_CONFIG_HOME", async () => {
    const s = setup(false); // a root-owned checkout: root may start there
    const rootHome = path.join(path.dirname(s.g.root), 'root-home');
    mkdirSync(path.join(rootHome, '.config'), { recursive: true });
    const rootEnv = { XDG_CONFIG_HOME: path.join(rootHome, '.config') };
    const plan = await planned({ ...s.g, env: rootEnv }, draft('init', [editX]));
    await beginTransaction(s.g.root, plan, rootEnv);
    await applyStepAt(s.g.root, plan, 0, applyOpts({ ...s.g, env: rootEnv }, plan));
    const dir = path.join(rootHome, '.config', 'izzy-ds');
    expect(await rollbackPending(s.g.root, { XDG_CONFIG_HOME: '/root/.config', SUDO_UID: String(uid) }).catch((e: Error) => e.message)).toBe(
      notYours(IN_JOURNAL, plan.digest, 0, dir, viaXdg('sudo ', dir)),
    );
    expect(await rollbackPending(s.g.root, { XDG_CONFIG_HOME: '/root/.config' }).catch((e: Error) => e.message)).toBe(notYours(IN_JOURNAL, plan.digest, 0, dir, viaXdg('', dir)));
    expect(await rollbackPending(s.g.root, rootEnv)).toEqual(['docs/x.md']);
  });
});

describe.runIf(asRoot)("round 13, row 4 (M-3): what root's own apply writes is the developer's, owner and group", { timeout: 120_000 }, () => {
  it('a mixed checkout (top and .izzy-ds root\'s, docs the developer\'s): the step file and every folder it made', async () => {
    const s = setup(false);
    chown(path.join(s.g.root, 'docs'), `${uid}:${gid}`);
    const rootHome = tempDir('izzy-ds-roothome-');
    const rootFx: Fixture = { root: s.g.root, home: rootHome, env: { XDG_CONFIG_HOME: rootHome } };
    const plan = await planned(rootFx, draft('init', [editX, { kind: 'create', path: 'docs/new/sub/deep/a.md', contents: 'a\n', owner: 'project' }]));
    expect(await applyPlan(s.g.root, applyOpts(rootFx, plan, { consented: true }))).toMatchObject({ status: 'applied', applied: 2 });
    for (const rel of ['docs/x.md', 'docs/new', 'docs/new/sub', 'docs/new/sub/deep', 'docs/new/sub/deep/a.md']) {
      expect([rel, ...ownerAndGroup(path.join(s.g.root, rel))]).toEqual([rel, uid, gid]);
    }
    rmSync(rootHome, { recursive: true, force: true });
  });
});

describe.runIf(realSudo)("round 13, row 1(c): no run writes a per-user folder inside a HOME another uid owns", { timeout: 120_000 }, () => {
  it("root with HOME kept (the developer's) in a root-owned repo: refused before writing; no root-owned ~/.config/izzy-ds", async () => {
    const s = setup(false);
    chown(s.g.home, `${uid}:${gid}`);
    const refusal = `${s.g.home} belongs to uid ${uid}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid 0 owns`;
    expect(run(s, 'plan', { steps: [editX], sudo: 'kept', xdg: null })).toEqual({ error: refusal });
    expect(existsSync(s.dir)).toBe(false);
    // with the developer's per-user folder there (the pre-check would name it, as root's message), the HOME is named first
    mkdirSync(s.dir, { mode: 0o700 });
    chown(s.dir, `${uid}:${gid}`);
    expect(run(s, 'rollback', { sudo: 'kept', xdg: null })).toEqual({ error: refusal }); // apply's gate is the same call
    expect(await foreignOwned(s.g.home, uid, true)).toBeNull();
  });

  it("XDG_CONFIG_HOME set to the developer's ~/.config: refused, unless its izzy-ds folder is root's own (the way out's exception)", async () => {
    const s = setup(false);
    chown(s.g.home, `${uid}:${gid}`);
    const env = { XDG_CONFIG_HOME: path.join(s.g.home, '.config') };
    const g = { ...s.g, env };
    expect(await planned(g, draft('init', [editX])).catch((e: Error) => e.message)).toBe(
      `${env.XDG_CONFIG_HOME} belongs to uid ${uid}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid 0 owns`,
    );
    expect(existsSync(s.dir)).toBe(false);
    mkdirSync(s.dir, { mode: 0o700 }); // root's own per-user folder there, as an older izzy-ds left it
    const plan = await planned(g, draft('init', [editX]));
    expect(await applyPlan(s.g.root, applyOpts(g, plan, { consented: true }))).toMatchObject({ status: 'applied' });
  });

  it("row 1(d): the developer's own per-user folder, root's, inside their own HOME: planning names the chown; followed, it plans", async () => {
    const s = setup();
    mkdirSync(s.dir, { mode: 0o700 });
    chown(s.dir, '0:0');
    const r = run(s, 'plan', { steps: [editX] });
    expect(r).toEqual({
      error: `${s.dir} is owned by another user (uid 0), as a run under sudo leaves it; izzy-ds keeps its per-user records only in a folder you own: make it yours (sudo chown -R ${uid} ${s.dir}), then run the command again`,
    });
    follow(r.error!);
    expect(run(s, 'plan', { steps: [editX] }).ok).toMatch(/^sha256:/);
  });
});

describe.runIf(asRoot)("row 2 (round 11): the developer's own transaction with root-owned leftovers: one chown, then a finished rollback", { timeout: 120_000 }, () => {
  // the developer's apply killed after two steps (docs/x.md edited, docs/new/sub/a.md made), then a root run left things root's
  function killedByDeveloper(): { s: Setup; state: string; made: string } {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createNested] }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2 }).ok).toBe('stopped after 2 step(s)');
    return { s, state: path.join(s.g.root, '.izzy-ds'), made: path.join(s.g.root, 'docs/new') };
  }
  const chownMessage = (entries: string[], folders: string[]) =>
    `${entries.join(', ')} ${entries.length === 1 ? 'is' : 'are'} owned by another user (uid 0), as a run under sudo leaves ${entries.length === 1 ? 'it' : 'them'}; ` +
    `izzy-ds changes only what you own: make ${entries.length === 1 ? 'it' : 'them'} yours (sudo chown -R ${uid} ${folders.join(' ')}), then run the command again`;

  it('.izzy-ds and the folders the apply made are root\'s: the command names .izzy-ds and the outermost made folder (from the record)', async () => {
    const { s, state, made } = killedByDeveloper();
    chown(state, '0:0');
    chown(made, '0:0');
    const r = run(s, 'rollback');
    expect(r).toEqual({ error: chownMessage([state, made], [state, made]) });
    follow(r.error!);
    expect([...(run(s, 'rollback').ok as string[])].sort()).toEqual(['docs/new/sub/a.md', 'docs/x.md']);
    expect(existsSync(made)).toBe(false);
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(run(s, 'rollback')).toEqual({ ok: [] });
  });

  it("the per-user folder is root's too (its record unreadable): the made folders come from the journal's paths", async () => {
    const { s, state, made } = killedByDeveloper();
    chown(s.dir, '0:0');
    chown(state, '0:0');
    chown(made, '0:0');
    const r = run(s, 'rollback');
    expect(r).toEqual({ error: chownMessage([s.dir, state, made], [s.dir, state, made]) });
    follow(r.error!);
    expect([...(run(s, 'rollback').ok as string[])].sort()).toEqual(['docs/new/sub/a.md', 'docs/x.md']);
    expect(run(s, 'rollback')).toEqual({ ok: [] });
  });

  it("nothing pending, the developer's plan record is root's: the command gives back the folder, and the apply then works", async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX] }).ok).toMatch(/^sha256:/);
    const record = path.join(s.dir, readdirSync(s.dir).find((n) => n.startsWith('plans-'))!);
    chown(record, '0');
    const r = run(s, 'apply');
    expect(r).toEqual({ error: chownMessage([record], [s.dir]) });
    follow(r.error!);
    expect(run(s, 'apply')).toEqual(appliedN(1));
  });
});

describe.runIf(asRoot)('row 4: as root, a path another uid owns is refused with a way out that works, never a chown to root', { timeout: 120_000 }, () => {
  const sudoEnv = (g: Fixture): Fixture => ({ ...g, env: { ...g.env, SUDO_UID: String(uid) } });

  for (const sudo of [true, false]) {
    const how = sudo ? 'SUDO_UID set' : 'root without SUDO_UID';
    it(`${how}: a developer's file inside root's own state is named as theirs`, async () => {
      const s = setup(false); // all root's: a root run that made everything
      const g = sudo ? sudoEnv(s.g) : s.g;
      const plan = await planned(g, draft('init', [editX]));
      const file = path.join(s.g.root, '.izzy-ds/plan.json');
      chown(file, `${uid}:${gid}`);
      expect(await applyPlan(s.g.root, applyOpts(g, plan, { consented: true })).catch((e: Error) => e.message)).toBe(asRootRefusal(file, uid, sudo));
    });

    it(`${how}: a planning run whose plan record is the developer's names that record, not a chown`, async () => {
      const s = setup(false);
      const g = sudo ? sudoEnv(s.g) : s.g;
      await planned(g, draft('init', [editX]));
      const record = path.join(s.dir, readdirSync(s.dir).find((n) => n.startsWith('plans-'))!);
      chown(record, `${uid}:${gid}`);
      expect(await planned(g, draft('init', [editX], { phase: 'again' })).catch((e: Error) => e.message)).toBe(asRootRefusal(record, uid, sudo));
    });

    it(`${how}: a planning run in a root-owned repo, with the developer's per-user folder, names that folder`, async () => {
      const s = setup(false);
      const g = sudo ? sudoEnv(s.g) : s.g;
      mkdirSync(s.dir, { recursive: true });
      chown(s.dir, `${uid}:${gid}`);
      expect(await planned(g, draft('init', [editX])).catch((e: Error) => e.message)).toBe(asRootRefusal(s.dir, uid, sudo));
    });
  }

  it("root without SUDO_UID over a checkout another uid owns (a CI container): refused before planning; run as that uid, the apply succeeds and what it wrote is theirs", async () => {
    // the checkout, its committed .izzy-ds/manifest.json and the developer's home are uid's; root has a home of its own
    const s = setup(false);
    await saveManifest(s.g.root, { version: 1, kit: '0.0.0', files: {}, blocks: {} });
    const top = path.dirname(s.g.root);
    chown(top, `${uid}:${gid}`);
    const rootHome = path.join(top, 'root-home');
    mkdirSync(path.join(rootHome, '.config'), { recursive: true });
    const ci: Fixture = { root: s.g.root, home: rootHome, env: { XDG_CONFIG_HOME: path.join(rootHome, '.config') } };
    const refusal = asRootRefusal(s.g.root, uid, false);
    expect(refusal.replace(s.g.root, '<path>')).not.toMatch(/sudo/); // the test's own folder name has `sudo` in it
    expect(await planned(ci, draft('init', [editX, createA])).catch((e: Error) => e.message)).toBe(refusal);
    expect(await rollbackPending(s.g.root, ci.env).catch((e: Error) => e.message)).toBe(refusal);
    expect(existsSync(path.join(s.g.root, '.izzy-ds/plan.json'))).toBe(false); // nothing written
    // the way out: the job runs as uid (here a child process with that uid and gid, as `setpriv --reuid`/`su` would)
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    expect(run(s, 'apply')).toEqual(appliedN(2));
    expect(read(s, 'docs/x.md')).toBe('x2\n');
    for (const rel of ['docs/x.md', 'docs/new', 'docs/new/a.md', '.izzy-ds/journal.json', '.izzy-ds/manifest.json']) expect([rel, ownerOf(path.join(s.g.root, rel))]).toEqual([rel, uid]);
    expect(await foreignOwned(s.g.root, uid, true)).toBeNull(); // nothing in the checkout is root's
  });

  it('root with root-owned state, as in a CI container, applies and rolls back as before', async () => {
    const s = setup(false);
    const plan = await planned(s.g, draft('init', [editX, createA]));
    expect(await applyPlan(s.g.root, applyOpts(s.g, plan, { consented: true }))).toMatchObject({ status: 'applied', applied: 2 });
    expect(read(s, 'docs/x.md')).toBe('x2\n');
    const again = await planned(s.g, draft('init', [{ kind: 'integrate', path: 'docs/x.md', before: 'x2\n', after: 'x3\n', description: 'edit' }], { phase: 'second' }));
    await beginTransaction(s.g.root, again, s.g.env);
    await applyStepAt(s.g.root, again, 0, applyOpts(s.g, again));
    expect(await rollbackPending(s.g.root, s.g.env)).toEqual(['docs/x.md']);
    expect(read(s, 'docs/x.md')).toBe('x2\n');
  });
});

describe.runIf(asRoot)("row 7: a uid with no passwd entry and HOME=/ is told how to give izzy-ds a per-user folder", { timeout: 120_000 }, () => {
  it('the refusal names HOME and XDG_CONFIG_HOME; following it with XDG_CONFIG_HOME set, the apply succeeds', async () => {
    const nobody = { uid: 1234, gid: 1234, home: '/' }; // test input: a uid with no entry in /etc/passwd
    expect(spawnSync('getent', ['passwd', '1234']).status).not.toBe(0);
    const s = setup(false);
    chown(path.dirname(s.g.root), '1234:1234');
    // round 13, row 1(c): HOME=/ is root's, so that is named first (no run writes a per-user folder in another uid's HOME)
    const refusal = '/ belongs to uid 0; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid 1234 owns';
    expect(run(s, 'plan', { steps: [editX], as: nobody, xdg: null })).toEqual({ error: refusal });
    expect(run(s, 'rollback', { as: nobody, xdg: null })).toEqual({ error: refusal });
    const xdg = path.join(path.dirname(s.g.root), 'home', '.config'); // a folder uid 1234 owns
    expect(run(s, 'plan', { steps: [editX], as: nobody, xdg }).ok).toMatch(/^sha256:/);
    expect(run(s, 'apply', { as: nobody, xdg })).toEqual(appliedN(1));
    expect(ownerOf(path.join(s.g.root, 'docs/x.md'))).toBe(1234);
  });
});
