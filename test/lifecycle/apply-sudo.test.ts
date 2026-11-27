import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adoptPending, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { assertStateHomeYours, foreignOwned } from '../../src/lifecycle/user-dir.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, planned, type Fixture } from './helpers/apply-fixture.js';
import { followWays, transcript, type Followed } from './helpers/follow.js';
import { cliAt, pinned } from './helpers/printed.js';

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
  const g: Fixture = { root: realpathSync.native(root), home, env: { XDG_CONFIG_HOME: path.join(home, '.config') } };
  return { g, dir: path.join(home, '.config', 'izzy-ds') };
}
function chown(p: string, owner: string): void {
  const r = spawnSync('chown', ['-R', owner, p], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}
// Round 16 changes this: the checkout is shared, the developer's HOME isn't. Round 15's chmod of the whole test folder made the
// developer's ~/.config writable by every uid and not sticky, which row 7 refuses (any uid could swap what it holds).
function shareCheckout(s: Setup): void {
  chmodSync(path.dirname(s.g.root), 0o755);
  chmodTree(s.g.root);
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
  envs?: Record<string, string>; // with xdg null: added to the environment as it comes (after a sudo)
  umask?: boolean; // run under umask 077 (as root's shell may have it)
  as?: { uid: number; gid: number; home: string };
  sudo?: 'reset' | 'kept' | 'to-developer'; // a real sudo: from the developer to root (HOME reset or kept), or from root to the developer
  sudoTo?: { user: string; home: 'reset' | 'kept' }; // a real `sudo -u <user>` from the developer
}
// One izzy-ds run in a child process: as the developer (default), as another uid, or through a real sudo.
function run(s: Setup, step: 'plan' | 'apply' | 'rollback' | 'adopt' | 'killed' | 'cli-apply' | 'cli-rollback' | 'cli-adopt', o: Run = {}): Out {
  const xdg = o.xdg === undefined ? s.g.env.XDG_CONFIG_HOME : o.xdg;
  const payload = JSON.stringify({ step, root: s.g.root, ...(xdg === null ? {} : { xdg }), ...(o.envs ? { envs: o.envs } : {}), draft: draft('init', o.steps ?? []), killed: o.killed ?? 0 });
  const plain = [process.execPath, '--experimental-transform-types', '--no-warnings', child, payload];
  const node = o.umask ? ['sh', '-c', 'umask 077; exec "$@"', 'sh', ...plain] : plain;
  const who = o.as ?? { uid, gid, home: s.g.home };
  const argv = o.sudoTo
    ? ['sudo', '-n', ...(o.sudoTo.home === 'kept' ? ['--preserve-env=HOME'] : []), '-u', o.sudoTo.user, ...node]
    : o.sudo === 'reset'
      ? ['sudo', '-n', ...node]
      : o.sudo === 'kept'
        ? ['sudo', '-n', '--preserve-env=HOME', ...node]
        : o.sudo === 'to-developer'
          ? ['sudo', '-n', '-u', `#${uid}`, ...node]
          : node;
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
// PR #21 review: `sudo chown <uid> <folder> && sudo chown -R …` too (an unclaimed staging folder kept out of the -R).
function follow(message: string): void {
  const m = /\((sudo chown [^)]*)\), then run the command again$/.exec(message);
  expect(m, message).not.toBeNull();
  const r = spawnSync('sh', ['-c', m![1]!.replace(/\bsudo /g, '')], { encoding: 'utf8' });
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
// Rounds 13 and 14, row 1(b): the refusal for a run that isn't the transaction's owner. `subject`: the journal, or the staging
// folder (its `pending` lost); `dir`: the per-user folder the transaction recorded; `way`: its way out, or null when that
// folder isn't here ("finish it there", or, round 16, --adopt; round 15's steps by hand are gone).
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
const IN_JOURNAL = `${JOURNAL_PATH} records an apply in progress`;
const inStaging = (id: string) => `${stagingDir(id)} holds an apply in progress`;
const ADOPT = (root: string) => `if that run, container or machine is gone for good, run ${cliAt(root)} apply --rollback --adopt`;
// round 17, row 3: root's transaction where rule (a) lets root work: --adopt as root, with root's recorded folder
const rootAdopt = (root: string) => `if that run, container or machine is gone for good, run sudo env XDG_CONFIG_HOME=/root/.config ${pinned(root)} apply --rollback --adopt`;
// whether the developer can look at `p` (stat): another uid's per-user folder, under a HOME of mode 0700, usually can't be
const canStat = (p: string) => spawnSync('stat', [p], { uid, gid }).status === 0;
// Round 17, row 3: `reader`, a uid that can't read `dir` (another uid's per-user folder usually is one), is never told the
// transaction can be reached: the refusal says so, and names --adopt after the run-as-owner way out (`adopt`: unprefixed, or
// root's in a checkout rule (a) lets root work in)
// Round 18 (finding 4): that --adopt is, by default, the owner's own way out with --adopt (only the owner can check its lock)
const ownersAdopt = (way: string) => `if that run, container or machine is gone for good, ${way.replace(' apply --rollback', ' apply --rollback --adopt')}`;
// `root`: the checkout, for the --adopt way out when `way` is null
const notYours = (subject: string, id: string, owner: number, dir: string, way: string | null, reader?: number, adopt?: string, root?: string) =>
  `${subject} (${id}) that ${owner === 0 ? 'root' : `uid ${owner}`} began, with its record in ${dir}${way === null ? ", which isn't here" : reader === undefined ? '' : `, which uid ${reader} can't read`}; ` +
  `izzy-ds finishes a transaction only as the uid that began it, from that record, so nothing was changed: ${way === null ? `${ELSEWHERE}; ${ADOPT(root!)}` : reader === undefined ? `${way}; ${ELSEWHERE}` : `${way}; ${ELSEWHERE}; ${adopt ?? ownersAdopt(way)}`}`;
// Round 16: a refusal whose second way out is --adopt, with `why` the reason the recorded folder can't be used
const lostAt = (subject: string, id: string, owner: number, dir: string, why: string, root: string) =>
  `${subject} (${id}) that ${owner === 0 ? 'root' : `uid ${owner}`} began, with its record in ${dir}${why}; izzy-ds finishes a transaction only as the uid that ` +
  `began it, from that record, so nothing was changed: ${ELSEWHERE}; ${ADOPT(root)}`;
// Codex review A2-1: a prefixed way out (another uid) names the pinned form, never the checkout's
const viaXdg = (prefix: string, dir: string, root: string) => `run ${prefix}env XDG_CONFIG_HOME=${path.dirname(dir)} ${prefix === '' ? cliAt(root) : pinned(root)} apply --rollback`;
// round 14, row 3: the container's accounts by name (sudo -u <name>): the developer, and the two others
const DEV = 'node';
// The way out as printed, run through sh by `from` (the developer by default): its prefix (`sudo`, `sudo -u <name>` or
// `sudo setpriv …`, given -n, and HOME kept or reset as the test says) and its `env XDG_CONFIG_HOME=…`, with
// the printed pinned izzy-ds's `apply --rollback` (fix 2d: `npx izzy-ds@<v>` here, no local install; R2-1: as another uid,
// `env -C / npx --prefix=/ izzy-ds@<v> --root <root>`) as this child's --rollback.
const WAY = /: run (.*?)(?:env XDG_CONFIG_HOME=('(?:[^']|'\\'')*'|\S+) )?(?:env -C \/ )?npx (?:--prefix=\/ )?izzy-ds@\S+(?: --root (?:'(?:[^']|'\\'')*'|\S+))? apply --rollback; if izzy-ds ran in a container or on another machine, finish it there(?:; if that run, container or machine is gone for good, run .*)?$/;
const shq = (w: string) => `'${w.replace(/'/g, `'\\''`)}'`;
function followWay(s: Setup, said: string, home: 'reset' | 'kept', from = { uid, gid, home: s.g.home }): Out {
  const m = WAY.exec(said);
  expect(m, said).not.toBeNull();
  const sudo = m![1]!.replace(/^sudo /, `sudo -n${home === 'kept' ? ' --preserve-env=HOME' : ''} `);
  const node = [process.execPath, '--experimental-transform-types', '--no-warnings', child, JSON.stringify({ step: 'rollback', root: s.g.root })].map(shq).join(' ');
  const xdg = m![2] === undefined ? '' : `env XDG_CONFIG_HOME=${m![2]} `;
  const r = spawnSync('sh', ['-c', `${sudo}${xdg}${node}`], { uid: from.uid, gid: from.gid, env: { PATH: process.env.PATH, HOME: from.home }, cwd: from.home, encoding: 'utf8' });
  expect(r.status, `${r.stderr}${r.stdout}`).toBe(0);
  return JSON.parse(r.stdout) as Out;
}
const ownerAndGroup = (p: string) => [lstatSync(p).uid, lstatSync(p).gid];
// Round 16: the --adopt way out as printed (`run izzy-ds apply --rollback --adopt`, never with a prefix), through sh as
// `from` (the developer by default), with `izzy-ds apply --rollback --adopt` as this child's CLI `cli-adopt`.
function followAdopt(s: Setup, said: string, from = { uid, gid, home: s.g.home }): Out {
  expect(said.endsWith(`; if that run, container or machine is gone for good, run ${cliAt(s.g.root)} apply --rollback --adopt`), said).toBe(true);
  const node = [process.execPath, '--experimental-transform-types', '--no-warnings', child, JSON.stringify({ step: 'cli-adopt', root: s.g.root })].map(shq).join(' ');
  const r = spawnSync('sh', ['-c', node], { uid: from.uid, gid: from.gid, env: { PATH: process.env.PATH, HOME: from.home }, cwd: from.home, encoding: 'utf8' });
  expect(r.status, `${r.stderr}${r.stdout}`).toBe(0);
  return JSON.parse(r.stdout) as Out;
}
const appliedN = (n: number) => ({ ok: { status: 'applied', applied: n, ran: [], next: [] } });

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
        const refusal = notYours(IN_JOURNAL, pending.id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE, s.g.root), uid);
        expect(run(s, 'rollback')).toEqual({ error: refusal });
        expect(run(s, 'apply')).toEqual({ error: refusal });
        expect(run(s, 'plan', { steps: [editX], })).toEqual({ error: refusal });
        // a plain `sudo izzy-ds apply --rollback` with HOME kept finds another per-user folder: the same way out, no loop (root
        // can read its own folder, so it is told the run as owner alone)
        expect(run(s, 'rollback', { sudo: 'kept', xdg: null })).toEqual({ error: notYours(IN_JOURNAL, pending.id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE, s.g.root)) });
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
    // root's own HOME, not inside the developer's folder (round 14, row 1 refuses a per-user folder another uid can swap)
    const rootHome = tempDir('izzy-ds-roothome-');
    mkdirSync(path.join(rootHome, '.config'), { recursive: true });
    const rootEnv = { XDG_CONFIG_HOME: path.join(rootHome, '.config') };
    const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
    await beginTransaction(s.g.root, plan, rootEnv);
    await applyStepAt(s.g.root, plan, 0, applyOpts({ ...s.g, env: rootEnv }, plan));
    const dir = path.join(realpathSync.native(rootHome), '.config', 'izzy-ds');
    const refusal = notYours(IN_JOURNAL, plan.digest, 0, dir, viaXdg('sudo ', dir, s.g.root), uid);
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
      error: `${file} is owned by another user (uid 0), as a run under sudo leaves it; izzy-ds changes only what you own: make it yours (sudo chown -R ${uid} ${file}), then run the command again`, // R1-6: the root-owned entry itself
    });
  });

  for (const devFolder of [false, true]) {
    it(`X2${devFolder ? 'b' : ''}, the Docker Desktop shape: root began in a container whose records this machine lacks${devFolder ? ' (the developer has a per-user folder)' : ''}: "finish it there", or --adopt, from every run; finishing there works`, async () => {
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
      const dir = path.join(realpathSync.native(ctr), '.config', 'izzy-ds');
      chown(s.g.root, '0:0');
      await beginTransaction(s.g.root, plan, ctrEnv);
      for (const i of [0, 1]) await applyStepAt(s.g.root, plan, i, applyOpts({ ...s.g, env: ctrEnv }, plan));
      // on the host: the checkout is the developer's, and the container's HOME isn't here
      const away = tempDir('izzy-ds-ctr-away-');
      rmSync(away, { recursive: true });
      renameSync(ctr, away);
      chown(s.g.root, `${uid}:${gid}`);
      const refusal = notYours(IN_JOURNAL, plan.digest, 0, dir, null, undefined, undefined, s.g.root);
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

  // Round 16: the second way out, followed through sh as printed by the developer on the host: --adopt takes the container
  // root's transaction over, and the rollback finishes as the developer's own (X8: what it restores is the developer's)
  it("X2c, the Docker Desktop shape: the developer follows --adopt as printed; the rollback finishes and the repo stays the developer's", async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
    const ctr = tempDir('izzy-ds-ctr-');
    const ctrEnv = { XDG_CONFIG_HOME: path.join(ctr, '.config') };
    const dir = path.join(realpathSync.native(ctr), '.config', 'izzy-ds');
    chown(s.g.root, '0:0');
    await beginTransaction(s.g.root, plan, ctrEnv);
    for (const i of [0, 1]) await applyStepAt(s.g.root, plan, i, applyOpts({ ...s.g, env: ctrEnv }, plan));
    rmSync(ctr, { recursive: true, force: true }); // the container, gone for good
    chown(s.g.root, `${uid}:${gid}`);
    const refusal = notYours(IN_JOURNAL, plan.digest, 0, dir, null, undefined, undefined, s.g.root);
    expect(run(s, 'rollback')).toEqual({ error: refusal });
    expect(followAdopt(s, refusal)).toEqual({ ok: { code: 0, out: 'izzy-ds apply --rollback: restored 2 files\n  docs/new/a.md\n  docs/x.md\n', err: '' } });
    expect([read(s, 'docs/x.md'), existsSync(path.join(s.g.root, 'docs/new')), await pendingOf(s)]).toEqual(['x\n', false, null]);
    expect(ownerAndGroup(path.join(s.g.root, 'docs/x.md'))).toEqual([uid, gid]);
    expect(await foreignOwned(s.g.root, uid, true)).toBeNull();
    expect(run(s, 'rollback')).toEqual({ ok: [] });
  });

  for (const home of ['reset', 'kept'] as const) {
    it(`X3 (M-1): root's transaction, its journal lost: the developer is told the way out from owner.json, never a chown; the copy stays; followed (HOME ${home}), it finishes`, async () => {
      const s = setup();
      expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null }).ok).toBe('stopped after 2 step(s)');
      const id = (await pendingOf(s))!.id;
      rmSync(path.join(s.g.root, JOURNAL_PATH)); // git clean: the apply created journal.json
      const refusal = notYours(inStaging(id), id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE, s.g.root), uid);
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
    it(`X8: another uid (1001, \`other\`) began it: the way out is sudo -u other with its XDG_CONFIG_HOME, never a chown; followed (HOME ${home}), it finishes`, async () => {
      const s = setup();
      shareCheckout(s);
      // round 14, row 1: its own HOME, not inside the developer's folder (which the developer could swap)
      const other = { uid: 1001, gid: 1001, home: tempDir('izzy-ds-other-home-') };
      chown(other.home, '1001:1001');
      const otherXdg = path.join(other.home, '.config');
      expect(run(s, 'plan', { steps: [editX, createA], as: other, xdg: otherXdg }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, as: other, xdg: otherXdg }).ok).toBe('stopped after 2 step(s)');
      chmodTree(s.g.root);
      mkdirSync(s.dir, { mode: 0o700 });
      writeFileSync(path.join(s.dir, 'marker'), "the developer's own record\n");
      chown(path.join(s.g.home, '.config'), `${uid}:${gid}`);
      const dir = path.join(realpathSync.native(otherXdg), 'izzy-ds');
      const id = (await pendingOf(s))!.id;
      const refusal = notYours(IN_JOURNAL, id, 1001, dir, viaXdg('sudo -u other ', dir, s.g.root), uid); // round 14, row 3: by name
      expect(run(s, 'rollback')).toEqual({ error: refusal });
      expect(run(s, 'apply')).toEqual({ error: refusal });
      // 1001's own run with the developer's HOME (sudo -u keeps it): its own uid, another per-user folder; no sudo named
      expect(run(s, 'rollback', { as: { ...other, home: s.g.home }, xdg: null })).toEqual({ error: notYours(IN_JOURNAL, id, 1001, dir, viaXdg('', dir, s.g.root)) });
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
    const refusal = notYours(IN_JOURNAL, id, uid, s.dir, viaXdg(`sudo -u ${DEV} `, s.dir, s.g.root));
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
      notYours(IN_JOURNAL, plan.digest, 0, dir, viaXdg('sudo ', dir, s.g.root)),
    );
    expect(await rollbackPending(s.g.root, { XDG_CONFIG_HOME: '/root/.config' }).catch((e: Error) => e.message)).toBe(notYours(IN_JOURNAL, plan.digest, 0, dir, viaXdg('', dir, s.g.root)));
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

describe.runIf(realSudo)("rounds 13 and 14, row 1(c): no run writes a per-user folder another uid can reach", { timeout: 300_000 }, () => {
  it("root with HOME kept (the developer's) in a root-owned repo: refused before writing; no root-owned ~/.config/izzy-ds", async () => {
    const s = setup(false);
    chown(s.g.home, `${uid}:${gid}`);
    // round 14: the folder named is the one that would hold izzy-ds, as it resolves: the developer's ~/.config
    const refusal = `${path.join(s.g.home, '.config')} belongs to uid ${uid}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid 0 owns`;
    expect(run(s, 'plan', { steps: [editX], sudo: 'kept', xdg: null })).toEqual({ error: refusal });
    expect(existsSync(s.dir)).toBe(false);
    // with the developer's per-user folder there (the pre-check would name it, as root's message), the HOME is named first
    mkdirSync(s.dir, { mode: 0o700 });
    chown(s.dir, `${uid}:${gid}`);
    expect(run(s, 'rollback', { sudo: 'kept', xdg: null })).toEqual({ error: refusal }); // apply's gate is the same call
    expect(await foreignOwned(s.g.home, uid, true)).toBeNull();
  });

  // Round 14, row 1 changes this one: round 13's exception (an izzy-ds folder of root's own there) is gone. Inside a folder
  // the developer owns, the developer can swap it; every way out now names a record that passed this check when it began.
  it("XDG_CONFIG_HOME set to the developer's ~/.config: refused, an izzy-ds folder of root's own there or not", async () => {
    const s = setup(false);
    chown(s.g.home, `${uid}:${gid}`);
    const env = { XDG_CONFIG_HOME: path.join(s.g.home, '.config') };
    const g = { ...s.g, env };
    const refusal = `${env.XDG_CONFIG_HOME} belongs to uid ${uid}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid 0 owns`;
    expect(await planned(g, draft('init', [editX])).catch((e: Error) => e.message)).toBe(refusal);
    expect(existsSync(s.dir)).toBe(false);
    mkdirSync(s.dir, { mode: 0o700 }); // root's own per-user folder there, as an older izzy-ds left it
    expect(await planned(g, draft('init', [editX])).catch((e: Error) => e.message)).toBe(refusal);
  });

  it("row 1(d): the developer's own per-user folder, root's, inside their own HOME: planning names the chown; followed, it plans", async () => {
    const s = setup();
    mkdirSync(s.dir, { mode: 0o700 });
    chown(s.dir, '0:0');
    const r = run(s, 'plan', { steps: [editX] });
    // round 14, row 10: a planning run makes round 11's ownership pre-check first, as apply does, in its words
    expect(r).toEqual({
      error: `${s.dir} is owned by another user (uid 0), as a run under sudo leaves it; izzy-ds changes only what you own: make it yours (sudo chown -R ${uid} ${s.dir}), then run the command again`,
    });
    follow(r.error!);
    expect(run(s, 'plan', { steps: [editX] }).ok).toMatch(/^sha256:/);
  });
});

describe.runIf(asRoot)("row 2 (round 11): the developer's own transaction with root-owned leftovers: the chown it names, then a finished rollback", { timeout: 120_000 }, () => {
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
    // Codex re-check R1-6: .izzy-ds is chowned alone (never -R over what a team could have planted in it), its root-owned
    // entries with -R
    const files = ['journal.json', 'plan.diff', 'plan.json', 'staging'].map((f) => path.join(state, f));
    expect(r).toEqual({
      error:
        `${[state, ...files, made].join(', ')} are owned by another user (uid 0), as a run under sudo leaves them; ` +
        `izzy-ds changes only what you own: make them yours (sudo chown ${uid} ${state} && sudo chown -R ${uid} ${[...files, made].join(' ')}), then run the command again`,
    });
    follow(r.error!);
    expect([...(run(s, 'rollback').ok as string[])].sort()).toEqual(['docs/new/sub/a.md', 'docs/x.md']);
    expect(existsSync(made)).toBe(false);
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(run(s, 'rollback')).toEqual({ ok: [] });
  });

  // PR #21 review (finding 3): with the record unreadable, no record of the developer's claims the staging folder, so the first
  // chown leaves its <hex> folder root's and names it on its own; once the record is the developer's again it claims that
  // folder, and round 11's chown of .izzy-ds follows. Walked as printed (fix1c): 3 runs, 2 chowns, rolled back.
  it("the per-user folder is root's too (its record unreadable): the made folders come from the journal's paths; the staging folder is chowned once the record claims it", async () => {
    const { s, state, made } = killedByDeveloper();
    chown(s.dir, '0:0');
    chown(state, '0:0');
    chown(made, '0:0');
    const staging = path.join(state, 'staging');
    const hex = path.join(s.g.root, stagingDir((await pendingOf(s))!.id));
    const r = run(s, 'rollback');
    const files = ['journal.json', 'plan.diff', 'plan.json'].map((f) => path.join(state, f));
    expect(r).toEqual({
      error:
        // PR #21 Opus review, finding 3: the record can't be read, so the folder is never called unclaimed
        `${staging} holds a folder another uid owns (${hex}: uid 0) that izzy-ds can't yet match to a record of yours, because ${s.dir} isn't yours; ` +
        `keep it: it may hold the only copies of your files from before an apply. It is left out of the chown below; ` +
        `once that is done, run the command again and izzy-ds will tell whether your record claims it. ` +
        `${[s.dir, state, ...files, staging, made].join(', ')} are owned by another user (uid 0), as a run under sudo leaves them; ` +
        `izzy-ds changes only what you own: make them yours (sudo chown ${uid} ${state} ${staging} && sudo chown -R ${uid} ${[s.dir, ...files, made].join(' ')}), then run the command again`,
    });
    follow(r.error!);
    const r2 = run(s, 'rollback');
    expect(r2).toEqual({ error: chownMessage([hex], [hex]) }); // R1-6: the staging folder itself, once the record claims it
    follow(r2.error!);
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

// Task 3, round 14 (task-3-round14.md): the round-13 re-reviewer's shell scenarios, as tests. The developer is `node` (uid
// 1000); `dev2` (uid 1002) has a HOME of its own; uid 1234 has no passwd entry. Each refusal is checked word for word, and
// each way out is followed as printed (followWay).
const DEV2 = { uid: 1002, gid: 1002, home: '/home/dev2' };
const hasDev2 = asRoot && spawnSync('getent', ['passwd', 'dev2']).status === 0;
const homeRefusal = (folder: string, owner: number, me: number) => `${folder} belongs to uid ${owner}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${me} owns`;
// what another uid made in `dir` (a find, never through a link)
const madeBy = (dir: string, uids: number[]) =>
  spawnSync('find', [dir, '(', ...uids.flatMap((u, i) => [...(i > 0 ? ['-o'] : []), '-uid', String(u)]), ')', '-print'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean);
// /root/.config made, for one test, a link to `target` (root's dotfiles shared with the developer's), then put back
function withRootConfigLink<T>(target: string, fn: () => T): T {
  const aside = '/root/.config-r14-aside';
  const had = existsSync('/root/.config');
  if (had) renameSync('/root/.config', aside);
  symlinkSync(target, '/root/.config');
  try {
    return fn();
  } finally {
    rmSync('/root/.config');
    if (had) renameSync(aside, '/root/.config');
  }
}

describe.runIf(realSudo)('round 14, row 1 (I-1): rule 1(c) checks the folder that will hold izzy-ds, as it resolves (S8, S12)', { timeout: 300_000 }, () => {
  // root works in a root-owned checkout (rule (a) allows it), from the developer's shell, through a real sudo
  function rootsCheckout(): Setup {
    const s = setup(false);
    chown(s.g.home, `${uid}:${gid}`);
    shareCheckout(s);
    return s;
  }
  it('S8: a missing XDG folder, a missing nested one and a missing HOME in the developer\'s HOME are refused naming the folder that resolves; nothing made', async () => {
    const s = rootsCheckout();
    const cases: [Record<string, string>, string][] = [
      [{ XDG_CONFIG_HOME: path.join(s.g.home, 'newcfg') }, s.g.home],
      [{ XDG_CONFIG_HOME: path.join(s.g.home, '.config', 'sub', 'cfg') }, path.join(s.g.home, '.config')],
      [{ HOME: path.join(s.g.home, 'nohome') }, s.g.home],
    ];
    for (const [envs, folder] of cases) expect([envs, run(s, 'plan', { steps: [editX], sudo: 'reset', xdg: null, envs })]).toEqual([envs, { error: homeRefusal(folder, uid, 0) }]);
    expect(madeBy(s.g.home, [0])).toEqual([]);
  });

  it("S8: an XDG folder of root's inside the developer's HOME is refused naming the developer's HOME, the folder above it", async () => {
    const s = rootsCheckout();
    const rootcfg = path.join(s.g.home, '.rootcfg');
    mkdirSync(rootcfg); // root's, inside the developer's HOME, which the developer can swap
    expect(run(s, 'plan', { steps: [editX], sudo: 'reset', xdg: null, envs: { XDG_CONFIG_HOME: rootcfg } })).toEqual({ error: homeRefusal(s.g.home, uid, 0) });
    expect(madeBy(s.g.home, [0])).toEqual([rootcfg]);
  });

  it("S8 and S12: /root/.config a link to the developer's ~/.config: root's planning and its apply are refused at the start, so no loop can arise", async () => {
    const s = rootsCheckout();
    const devConfig = path.join(s.g.home, '.config');
    // root's plan, made before its dotfiles were linked (its record in its own /root/.config)
    expect(run(s, 'plan', { steps: [editX, createA], sudo: 'reset', xdg: null }).ok).toMatch(/^sha256:/);
    withRootConfigLink(devConfig, () => {
      const refusal = { error: homeRefusal(devConfig, uid, 0) };
      expect(run(s, 'plan', { steps: [editX], sudo: 'reset', xdg: null })).toEqual(refusal);
      expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null })).toEqual(refusal); // its begin: refused, nothing written
      expect(run(s, 'rollback', { sudo: 'reset', xdg: null })).toEqual(refusal);
    });
    expect(madeBy(s.g.home, [0])).toEqual([]);
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(existsSync(path.join(s.g.root, JOURNAL_PATH))).toBe(false);
  });

  it.runIf(hasDev2)("S8: dev2's ~/.config a link to a world-writable folder of the developer's: refused naming that folder", async () => {
    const s = setup();
    shareCheckout(s);
    const linkto = path.join(s.g.home, 'linkto');
    mkdirSync(linkto);
    chown(linkto, `${uid}:${gid}`);
    spawnSync('chmod', ['777', linkto]);
    const dev2Config = path.join(DEV2.home, '.config');
    const aside = `${dev2Config}-r14-aside`;
    const had = existsSync(dev2Config);
    if (had) renameSync(dev2Config, aside);
    symlinkSync(linkto, dev2Config);
    try {
      expect(run(s, 'plan', { steps: [editX], xdg: null, sudoTo: { user: 'dev2', home: 'reset' } })).toEqual({ error: homeRefusal(linkto, uid, DEV2.uid) });
    } finally {
      rmSync(dev2Config);
      if (had) renameSync(aside, dev2Config);
    }
    expect(madeBy(s.g.home, [DEV2.uid])).toEqual([]);
  });

  it('S4: a uid with no passwd entry and XDG_CONFIG_HOME under /tmp still works; the developer is told setpriv with its uid and gid, and following it finishes', async () => {
    const s = setup();
    shareCheckout(s);
    const nobody = { uid: 1234, gid: 1234, home: '/' };
    const xdg = `/tmp/izzy-ds-c1234-${process.pid}`; // made by uid 1234 itself, in a sticky world-writable /tmp
    expect(spawnSync('getent', ['passwd', '1234']).status).not.toBe(0);
    try {
      expect(run(s, 'plan', { steps: [editX, createA], as: nobody, xdg }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, as: nobody, xdg }).ok).toBe('stopped after 2 step(s)');
      chmodTree(s.g.root);
      const id = (await pendingOf(s))!.id;
      const dir = path.join(xdg, 'izzy-ds');
      const refusal = notYours(IN_JOURNAL, id, 1234, dir, viaXdg('sudo setpriv --reuid=1234 --regid=1234 --clear-groups ', dir, s.g.root));
      expect(run(s, 'rollback')).toEqual({ error: refusal });
      expect([...(followWay(s, refusal, 'kept').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
      expect(read(s, 'docs/x.md')).toBe('x\n');
      expect(await pendingOf(s)).toBeNull();
    } finally {
      rmSync(xdg, { recursive: true, force: true });
    }
  });
});

describe.runIf(realSudo)('round 14, rows 2, 4, 7, 8 and 10: the CLI, the sweep, the modes, the sudo prefix and planning (S13, S15, S14, N-4, N-6)', { timeout: 300_000 }, () => {
  // root's transaction in a root-owned checkout, killed after 2 steps, then the checkout given to the developer (S13's shape:
  // the developer has never run izzy-ds here, so has no per-user folder)
  function rootsKilled(o: { umask?: boolean } = {}): Setup {
    const s = setup(false);
    chown(s.g.home, `${uid}:${gid}`);
    shareCheckout(s);
    expect(run(s, 'plan', { steps: [editX, createA], sudo: 'reset', xdg: null, ...o }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null, ...o }).ok).toBe('stopped after 2 step(s)');
    return s;
  }
  it("S13: the CLI's `izzy-ds apply --yes` and `--rollback` name row 1(b)'s way out before consent, and make no per-user folder", async () => {
    const s = rootsKilled();
    chown(path.dirname(s.g.root), `${uid}:${gid}`);
    const id = (await pendingOf(s))!.id;
    const way = notYours(IN_JOURNAL, id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE, s.g.root), uid); // round 17, row 3: root's folder can't be read
    for (const step of ['cli-apply', 'cli-rollback'] as const) expect(run(s, step)).toEqual({ ok: { code: 2, out: '', err: `izzy-ds apply: ${way}\n` } });
    expect(existsSync(s.dir)).toBe(false);
    // root through sudo with HOME kept: its own uid, another per-user folder, under sudo: `sudo` stays (row 8)
    expect(run(s, 'cli-apply', { sudo: 'kept', xdg: null })).toEqual({ ok: { code: 2, out: '', err: `izzy-ds apply: ${notYours(IN_JOURNAL, id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE, s.g.root))}\n` } });
    expect(existsSync(s.dir)).toBe(false);
    expect([...(followWay(s, way, 'kept').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  it("S15 (P-dbl): root's journal and owner.json lost: the developer's run leaves the copies, naming them once; root's own --rollback restores both files", async () => {
    const s = rootsKilled();
    chown(path.dirname(s.g.root), `${uid}:${gid}`);
    const id = (await pendingOf(s))!.id;
    rmSync(path.join(s.g.root, JOURNAL_PATH));
    rmSync(path.join(s.g.root, stagingDir(id), '.izzy-ds/owner.json'));
    const named = `izzy-ds apply: ${stagingDir(id)} holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) has it pending, run ${cliAt(s.g.root)} apply --rollback --adopt\n`;
    expect(run(s, 'cli-rollback')).toEqual({ ok: { code: 0, out: `${named}izzy-ds apply --rollback: restored 0 files\n`, err: '' } });
    expect(read(s, `${stagingDir(id)}/docs/x.md`)).toBe('x\n');
    expect([...(run(s, 'rollback', { sudo: 'reset', xdg: null }).ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(existsSync(path.join(s.g.root, '.izzy-ds/staging'))).toBe(false);
  });

  it("S14: root's run under umask 077: its journal and owner.json are 0644 and their folders 0755, so the developer gets row 1(b)'s way out; followed, it finishes", async () => {
    const s = rootsKilled({ umask: true });
    const id = (await pendingOf(s))!.id;
    const mode = (rel: string) => lstatSync(path.join(s.g.root, rel)).mode & 0o777;
    expect([JOURNAL_PATH, '.izzy-ds', '.izzy-ds/staging', stagingDir(id), `${stagingDir(id)}/.izzy-ds`, `${stagingDir(id)}/.izzy-ds/owner.json`].map(mode)).toEqual([
      0o644, 0o755, 0o755, 0o755, 0o755, 0o644,
    ]);
    // round 17, row 3: root's folder can't be read, and the checkout is root's (rule (a) lets root work in it): --adopt is root's
    const refusal = notYours(IN_JOURNAL, id, 0, ROOT_STATE, viaXdg('sudo ', ROOT_STATE, s.g.root), uid, rootAdopt(s.g.root));
    expect(run(s, 'rollback')).toEqual({ error: refusal });
    expect([...(followWay(s, refusal, 'reset').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  it("row 7: another uid's journal this run can't read (as an older izzy-ds left it under umask 077): its owner's way out, no folder, never a chown", async () => {
    const s = rootsKilled();
    chmodSync(path.join(s.g.root, '.izzy-ds'), 0o700);
    chmodSync(path.join(s.g.root, JOURNAL_PATH), 0o600);
    const refusal =
      `${JOURNAL_PATH} belongs to root, and uid ${uid} can't read it: it may hold an apply in progress that root began; izzy-ds finishes a transaction only as ` +
      `the uid that began it, so nothing was changed: run sudo ${pinned(s.g.root)} apply --rollback; ${ELSEWHERE}`;
    expect(run(s, 'rollback')).toEqual({ error: refusal });
    expect(run(s, 'plan', { steps: [editX] })).toEqual({ error: refusal });
    expect([...(followWay(s, refusal, 'reset').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  it("row 7: root's staging folder this run can't read, its journal lost: the same way out, from the folder's owner", async () => {
    const s = rootsKilled();
    const id = (await pendingOf(s))!.id;
    rmSync(path.join(s.g.root, JOURNAL_PATH));
    chmodSync(path.join(s.g.root, stagingDir(id)), 0o700);
    const refusal =
      `${stagingDir(id)} belongs to root, and uid ${uid} can't read it: it may hold an apply in progress that root began; izzy-ds finishes a transaction only ` +
      `as the uid that began it, so nothing was changed: run sudo ${pinned(s.g.root)} apply --rollback; ${ELSEWHERE}`;
    expect(run(s, 'rollback')).toEqual({ error: refusal });
    expect([...(followWay(s, refusal, 'reset').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  it.runIf(hasDev2)("N-4: dev2's own transaction; `sudo -u dev2` with HOME kept is told sudo -u dev2 with its XDG_CONFIG_HOME, and following it in the developer's shell finishes", async () => {
    const s = setup();
    shareCheckout(s);
    const dev2State = path.join(DEV2.home, '.config', 'izzy-ds');
    rmSync(dev2State, { recursive: true, force: true });
    try {
      expect(run(s, 'plan', { steps: [editX, createA], as: DEV2, xdg: null }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, as: DEV2, xdg: null }).ok).toBe('stopped after 2 step(s)');
      chmodTree(s.g.root);
      const id = (await pendingOf(s))!.id;
      const refusal = notYours(IN_JOURNAL, id, DEV2.uid, dev2State, viaXdg('sudo -u dev2 ', dev2State, s.g.root));
      expect(run(s, 'rollback', { xdg: null, sudoTo: { user: 'dev2', home: 'kept' } })).toEqual({ error: refusal });
      // round 17, row 3: a folder the developer can't look into is never answered as reachable
      expect(run(s, 'rollback')).toEqual({ error: canStat(dev2State) ? refusal : notYours(IN_JOURNAL, id, DEV2.uid, dev2State, viaXdg('sudo -u dev2 ', dev2State, s.g.root), uid) });
      expect([...(followWay(s, refusal, 'kept').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
    } finally {
      rmSync(dev2State, { recursive: true, force: true });
    }
  });

  it.runIf(hasDev2)('N-6: after dev2 applies in a shared checkout, the developer\'s planning names the chown, never a raw EACCES; followed, it plans', async () => {
    const s = setup();
    shareCheckout(s);
    const dev2State = path.join(DEV2.home, '.config', 'izzy-ds');
    try {
      expect(run(s, 'plan', { steps: [editX], as: DEV2, xdg: null }).ok).toMatch(/^sha256:/);
      expect(run(s, 'apply', { as: DEV2, xdg: null })).toEqual(appliedN(1));
      const state = path.join(s.g.root, '.izzy-ds');
      const r = run(s, 'plan', { steps: [createA] });
      // Codex re-check R1-6: .izzy-ds chowned alone, the entries dev2's apply left with -R
      const left = ['journal.json', 'manifest.json'].map((f) => path.join(state, f));
      expect(r.error).toBe(
        `${[state, ...left].join(', ')} are owned by another user (uid ${DEV2.uid}), as a run under sudo leaves them; izzy-ds changes only what you own: make them yours (sudo chown ${uid} ${state} && sudo chown -R ${uid} ${left.join(' ')}), then run the command again`,
      );
      follow(r.error!);
      expect(run(s, 'plan', { steps: [createA] }).ok).toMatch(/^sha256:/);
    } finally {
      rmSync(dev2State, { recursive: true, force: true });
    }
  });
});

describe.runIf(realSudo)("round 15, row 1 (I-1): mayUse checks the per-user folder as written and as it resolves (V3a, V3d, S12s, V4)", { timeout: 300_000 }, () => {
  // root works in a root-owned checkout (rule (a) allows it), from the developer's shell, through a real sudo keeping HOME
  function rootsCheckout(): Setup {
    const s = setup(false);
    chown(s.g.home, `${uid}:${gid}`);
    shareCheckout(s);
    return s;
  }
  // the developer's ~/.config made a link of the developer's own to `target`
  function devConfigLink(s: Setup, target: string): string {
    const config = path.join(s.g.home, '.config');
    rmSync(config, { recursive: true, force: true });
    symlinkSync(target, config);
    spawnSync('chown', ['-h', `${uid}:${gid}`, config]);
    return config;
  }
  for (const to of ['a sticky, world-writable folder of the developer\'s (V3a, S12s)', '/tmp itself (V3d)'] as const) {
    it(`root with HOME kept, the developer's ~/.config a link to ${to}: refused at the start, nothing made; the developer's own runs still work`, async () => {
      const s = rootsCheckout();
      const devcfg = to.startsWith('/tmp') ? '/tmp' : `/tmp/izzy-ds-r15-devcfg-${process.pid}`;
      if (devcfg !== '/tmp') {
        mkdirSync(devcfg, { mode: 0o1777 });
        chmodSync(devcfg, 0o1777);
        chown(devcfg, `${uid}:${gid}`);
      }
      // what is at <devcfg>/izzy-ds before (for /tmp, anything an earlier run left): nothing of this run's may appear there
      const at = path.join(devcfg, 'izzy-ds');
      const idOfAt = () => (existsSync(at) ? `${lstatSync(at).uid}:${lstatSync(at).ino}` : null);
      const before = idOfAt();
      try {
        // root's plan, made with HOME reset (its record in its own /root/.config), before the developer's link is there
        expect(run(s, 'plan', { steps: [editX, createA], sudo: 'reset', xdg: null }).ok).toMatch(/^sha256:/);
        const config = devConfigLink(s, devcfg);
        // resolved first: the developer's folder; or, for /tmp (root's), the developer's link as written
        const refusal = { error: devcfg === '/tmp' ? homeRefusal(config, uid, 0) : homeRefusal(devcfg, uid, 0) };
        expect(run(s, 'plan', { steps: [editX], sudo: 'kept', xdg: null })).toEqual(refusal);
        expect(run(s, 'killed', { killed: 2, sudo: 'kept', xdg: null })).toEqual(refusal);
        expect(run(s, 'rollback', { sudo: 'kept', xdg: null })).toEqual(refusal);
        expect(idOfAt()).toBe(before);
        expect([existsSync(path.join(s.g.root, JOURNAL_PATH)), read(s, 'docs/x.md')]).toEqual([false, 'x\n']);
        // the developer's own folder there is the developer's to use, in a checkout of the developer's
        if (devcfg !== '/tmp') {
          rmSync(path.join(s.g.root, '.izzy-ds'), { recursive: true, force: true });
          chown(path.dirname(s.g.root), `${uid}:${gid}`);
          expect(run(s, 'plan', { steps: [editX], xdg: null }).ok).toMatch(/^sha256:/);
          expect(lstatSync(path.join(devcfg, 'izzy-ds')).uid).toBe(uid);
        }
      } finally {
        if (devcfg !== '/tmp') rmSync(devcfg, { recursive: true, force: true });
      }
    });
  }

  it("V4 and V5: a root-owned folder that is sticky but not world-writable, or world-writable but not sticky, isn't the exception; /tmp's mode is", async () => {
    for (const [mode, ok] of [[0o1755, false], [0o777, false], [0o1777, true]] as const) {
      const d = `/tmp/izzy-ds-r15-mode-${mode.toString(8)}-${process.pid}`;
      mkdirSync(d);
      chmodSync(d, mode);
      try {
        const said = await assertStateHomeYours({ XDG_CONFIG_HOME: path.join(d, 'cfg') }, 'linux', uid).then(
          () => 'ok',
          (e: Error) => e.message,
        );
        expect([mode.toString(8), said]).toEqual([mode.toString(8), ok ? 'ok' : homeRefusal(d, 0, uid)]);
      } finally {
        rmSync(d, { recursive: true, force: true });
      }
    }
  });

  it("E8: root's own folder inside a sticky, world-writable folder the developer owns is refused naming that folder (its owner can rename what is in it)", async () => {
    const pub = `/tmp/izzy-ds-r15-pub-${process.pid}`;
    mkdirSync(pub);
    chmodSync(pub, 0o1777);
    chown(pub, `${uid}:${gid}`);
    mkdirSync(path.join(pub, 'rootcfg')); // root's
    const viaLink = `/tmp/izzy-ds-r15-rootlink-${process.pid}`;
    symlinkSync(path.join(pub, 'rootcfg'), viaLink); // root's own link: as written, nothing there is another uid's
    try {
      expect(await assertStateHomeYours({ XDG_CONFIG_HOME: path.join(pub, 'rootcfg') }, 'linux', 0).then(() => 'ok', (e: Error) => e.message)).toBe(homeRefusal(pub, uid, 0));
      // the same folder through root's link: refused by the folder it resolves through
      expect(await assertStateHomeYours({ XDG_CONFIG_HOME: viaLink }, 'linux', 0).then(() => 'ok', (e: Error) => e.message)).toBe(homeRefusal(pub, uid, 0));
    } finally {
      rmSync(viaLink, { force: true });
      rmSync(pub, { recursive: true, force: true });
    }
  });

  it("a link of the developer's on the way to a folder of root's is refused for root as written, though it resolves to root's own", async () => {
    const real = `/tmp/izzy-ds-r15-rootreal-${process.pid}`;
    const link = `/tmp/izzy-ds-r15-devlink-${process.pid}`;
    mkdirSync(path.join(real, 'cfg'), { recursive: true }); // root's
    symlinkSync(real, link);
    spawnSync('chown', ['-h', `${uid}:${gid}`, link]); // the developer's link, which the developer can point anywhere
    try {
      expect(await assertStateHomeYours({ XDG_CONFIG_HOME: path.join(link, 'cfg') }, 'linux', 0).then(() => 'ok', (e: Error) => e.message)).toBe(homeRefusal(link, uid, 0));
    } finally {
      rmSync(link);
      rmSync(real, { recursive: true, force: true });
    }
  });

  it("a link another uid owns, as written, is refused even when it leads to the developer's own folder", async () => {
    const own = `/tmp/izzy-ds-r15-own-${process.pid}`;
    const link = `/tmp/izzy-ds-r15-link-${process.pid}`;
    mkdirSync(own);
    chown(own, `${uid}:${gid}`);
    symlinkSync(own, link); // root's link, in /tmp
    try {
      expect(await assertStateHomeYours({ XDG_CONFIG_HOME: link }, 'linux', uid).then(() => 'ok', (e: Error) => e.message)).toBe(homeRefusal(link, 0, uid));
    } finally {
      rmSync(link);
      rmSync(own, { recursive: true, force: true });
    }
  });
});

describe.runIf(realSudo)('round 15, rows 3, 6 and 8: ownerOf, the name this machine has for a uid, and a gid apart from the uid', { timeout: 300_000 }, () => {
  it('V10: a uid with no passwd entry whose gid differs from it: setpriv gets the recorded gid; followed as printed, it finishes', async () => {
    const s = setup();
    shareCheckout(s);
    const nobody = { uid: 1234, gid: 4321, home: '/' };
    const xdg = `/tmp/izzy-ds-c1234g-${process.pid}`;
    expect(spawnSync('getent', ['passwd', '1234']).status).not.toBe(0);
    try {
      expect(run(s, 'plan', { steps: [editX, createA], as: nobody, xdg }).ok).toMatch(/^sha256:/);
      expect(run(s, 'killed', { killed: 2, as: nobody, xdg }).ok).toBe('stopped after 2 step(s)');
      chmodTree(s.g.root);
      const id = (await pendingOf(s))!.id;
      const dir = path.join(xdg, 'izzy-ds');
      const refusal = notYours(IN_JOURNAL, id, 1234, dir, viaXdg('sudo setpriv --reuid=1234 --regid=4321 --clear-groups ', dir, s.g.root));
      expect(run(s, 'rollback')).toEqual({ error: refusal });
      expect([...(followWay(s, refusal, 'kept').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
      expect(read(s, 'docs/x.md')).toBe('x\n');
    } finally {
      rmSync(xdg, { recursive: true, force: true });
    }
  });

  // Round 16, row 3 changes this one: a way out never names a folder mayUse refuses the uid that would run it, and the
  // developer's folder is one uid 1001 may not use, so `sudo -u other` with it (which looped) is gone: "finish it there", or
  // --adopt. The name this machine has for a uid is X8's, with other's own folder.
  it("row 6 (N-4): owner.json's uid edited to `other`'s (1001), its name left `node`: never `sudo -u` with a folder that uid may not use; finish it there, or --adopt", async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2 }).ok).toBe('stopped after 2 step(s)');
    const id = (await pendingOf(s))!.id;
    rmSync(path.join(s.g.root, JOURNAL_PATH)); // only owner.json says whose it is
    const file = path.join(s.g.root, stagingDir(id), '.izzy-ds/owner.json');
    const owner = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...owner, uid: 1001, user: DEV }, null, 2));
    chown(file, `${uid}:${gid}`);
    const dir = owner.stateDir as string;
    // another per-user folder of the developer's: its record doesn't hold the transaction, so owner.json decides
    const other = path.join(s.g.home, 'other-cfg');
    const r = run(s, 'rollback', { xdg: other });
    expect(r).toEqual({ error: lostAt(inStaging(id), id, 1001, dir, `, which uid 1001 may not use (${path.dirname(dir)} belongs to uid ${uid})`, s.g.root) });
    expect(r.error).not.toContain(`sudo -u ${DEV}`);
    expect(r.error).not.toContain('XDG_CONFIG_HOME=');
    // the developer's own run: its record holds the transaction, whatever owner.json says (row 1)
    expect([...(run(s, 'rollback').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
  });

  it('the same per-user folder at another path (a bind mount): ownerOf goes by its identity, so its owner finishes from either path', async () => {
    const s = setup(false); // root's own checkout: root plans and begins here, in this process
    const a = tempDir('izzy-ds-bind-a-');
    const b = tempDir('izzy-ds-bind-b-');
    const envA = { XDG_CONFIG_HOME: path.join(a, 'cfg') };
    const envB = { XDG_CONFIG_HOME: path.join(b, 'cfg') };
    const plan = await planned({ ...s.g, env: envA }, draft('init', [editX, createA]));
    expect(spawnSync('mount', ['--bind', a, b]).status).toBe(0);
    try {
      await beginTransaction(s.g.root, plan, envA);
      for (const i of [0, 1]) await applyStepAt(s.g.root, plan, i, applyOpts({ ...s.g, env: envA }, plan));
      // the same folder, by another real path: the record is there, and it is this run's own
      expect([...(await rollbackPending(s.g.root, envB))].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
      expect([read(s, 'docs/x.md'), await pendingOf(s)]).toEqual(['x\n', null]);
    } finally {
      spawnSync('umount', [b]);
    }
  });

  // Round 16 changes this one: --adopt, as printed, finishes it, never round 15's steps by hand
  it("the Docker Desktop shape, the container's record gone: root there gets both ways out, never \"set pending to null\"; --adopt finishes it", async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
    const ctr = tempDir('izzy-ds-ctr-');
    const ctrEnv = { XDG_CONFIG_HOME: path.join(ctr, '.config') };
    const dir = path.join(realpathSync.native(ctr), '.config', 'izzy-ds');
    chown(s.g.root, '0:0'); // the bind-mounted checkout, as the container sees it
    await beginTransaction(s.g.root, plan, ctrEnv);
    for (const i of [0, 1]) await applyStepAt(s.g.root, plan, i, applyOpts({ ...s.g, env: ctrEnv }, plan));
    rmSync(path.join(dir, 'pending.json')); // the container's record gone (its folder still the recorded one)
    const said = await rollbackPending(s.g.root, ctrEnv).then(
      () => 'finished',
      (e: Error) => e.message,
    );
    expect(said).toBe(
      `${IN_JOURNAL} (${plan.digest}) that root began, with its record in ${dir}, which no longer holds it; izzy-ds finishes a transaction only as the uid ` +
        `that began it, from that record, so nothing was changed: ${ELSEWHERE}; ${ADOPT(s.g.root)}`,
    );
    expect(said).not.toContain('Finish or undo it where it started');
    expect([...(await adoptPending(s.g.root, ctrEnv))].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
    chown(s.g.root, `${uid}:${gid}`);
    expect([read(s, 'docs/x.md'), existsSync(path.join(s.g.root, 'docs/new')), await pendingOf(s)]).toEqual(['x\n', false, null]);
    expect(run(s, 'rollback')).toEqual({ ok: [] });
    expect(run(s, 'plan', { steps: [editX] }).ok).toMatch(/^sha256:/);
    rmSync(ctr, { recursive: true, force: true });
  });
});

describe.runIf(realSudo)('round 16: --adopt, followed as printed, and a way out never names a folder mayUse refuses (O2, O3, N3, R7)', { timeout: 300_000 }, () => {
  // the developer's apply, stopped after both steps; the folder above its per-user folder (P) and its HOME
  const stopped = async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2 }).ok).toBe('stopped after 2 step(s)');
    const id = (await pendingOf(s))!.id;
    return { s, id, dir: path.join(realpathSync.native(path.dirname(s.dir)), 'izzy-ds'), P: realpathSync.native(path.dirname(s.dir)), home: realpathSync.native(s.g.home) };
  };
  const chownOne = (p: string, owner: string) => expect(spawnSync('chown', [owner, p]).status).toBe(0);
  // a folder of the developer's outside the HOME the test broke: what "a folder uid <n> owns" is followed with
  const ownFolder = () => {
    const d = tempDir('izzy-ds-r16-alt-');
    chown(d, `${uid}:${gid}`);
    return d;
  };
  const finished = async (s: Setup) => {
    expect([read(s, 'docs/x.md'), existsSync(path.join(s.g.root, 'docs/new')), await pendingOf(s)]).toEqual(['x\n', false, null]);
    expect(ownerAndGroup(path.join(s.g.root, 'docs/x.md'))).toEqual([uid, gid]);
    expect(await foreignOwned(s.g.root, uid, true)).toBeNull();
  };
  const restoredBoth = { ok: { code: 0, out: 'izzy-ds apply --rollback: restored 2 files\n  docs/new/a.md\n  docs/x.md\n', err: '' } };

  for (const [name, broken, why] of [
    ['O2: ~/.config (P) chowned to root', (t: { P: string }) => chownOne(t.P, '0:0'), (t: { P: string }) => `${t.P} belongs to uid 0`],
    ['O3: HOME chowned to uid 1001', (t: { home: string }) => chownOne(t.home, '1001'), (t: { home: string }) => `${t.home} belongs to uid 1001`],
  ] as const) {
    it(`${name}: lost, with --adopt and never that folder; --adopt names what to set, and from a folder of the developer's it finishes`, async () => {
      const t = await stopped();
      broken(t as never);
      const said = run(t.s, 'rollback').error!;
      expect(said).toBe(lostAt(IN_JOURNAL, t.id, uid, t.dir, `, which uid ${uid} may not use (${why(t as never)})`, t.s.g.root));
      expect(said).not.toContain('XDG_CONFIG_HOME=');
      // followed as printed: the developer's own per-user folder is that one, so --adopt names what to set; set, it finishes
      const first = followAdopt(t.s, said);
      expect(first).toEqual({ ok: { code: 2, out: '', err: `izzy-ds apply: ${why(t as never)}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${uid} owns\n` } });
      expect(run(t.s, 'cli-adopt', { xdg: ownFolder() })).toEqual(restoredBoth);
      await finished(t.s);
    });
  }

  it.runIf(hasDev2)("N3: the journal's uid edited to dev2's (1002): the developer's own record holds it, so the developer finishes; dev2 is told the record is in a folder it may not use", async () => {
    const t = await stopped();
    chmodSync(path.dirname(t.s.g.root), 0o755); // a checkout dev2 can read
    const j = path.join(t.s.g.root, JOURNAL_PATH);
    const journal = JSON.parse(readFileSync(j, 'utf8')) as { pending: Record<string, unknown> };
    writeFileSync(j, JSON.stringify({ ...journal, pending: { ...journal.pending, uid: DEV2.uid } }, null, 2));
    chown(j, `${uid}:${gid}`);
    const dev2State = path.join(DEV2.home, '.config', 'izzy-ds');
    rmSync(dev2State, { recursive: true, force: true });
    const said = run(t.s, 'rollback', { as: DEV2, xdg: null }).error!;
    expect(said).toBe(lostAt(IN_JOURNAL, t.id, DEV2.uid, t.dir, `, which uid ${DEV2.uid} may not use (${t.P} belongs to uid ${uid})`, t.s.g.root));
    expect(said).not.toContain('XDG_CONFIG_HOME=');
    expect(said).not.toContain('chmod');
    expect([existsSync(dev2State), read(t.s, 'docs/x.md')]).toEqual([false, 'x2\n']); // nothing made, nothing changed
    expect([...(run(t.s, 'rollback').ok as string[])].sort()).toEqual(['docs/new/a.md', 'docs/x.md']);
    await finished(t.s);
  });

  it("root's --adopt over the developer's transaction, its record lost, in the developer's repo: refused by rule (a) before any write; the developer's own --adopt finishes", async () => {
    const t = await stopped();
    rmSync(t.s.dir, { recursive: true }); // the developer's per-user folder lost: root can't reach the starter either
    const refusal = asRootRefusal(t.s.g.root, uid, true);
    for (const home of ['reset', 'kept'] as const) {
      expect(run(t.s, 'cli-adopt', { sudo: home, xdg: null })).toEqual({ ok: { code: 2, out: '', err: `izzy-ds apply: ${refusal}\n` } });
    }
    expect([read(t.s, 'docs/x.md'), (await pendingOf(t.s))?.id]).toEqual(['x2\n', t.id]);
    expect(await foreignOwned(t.s.g.root, uid, true)).toBeNull();
    expect(followAdopt(t.s, run(t.s, 'rollback').error!)).toEqual(restoredBoth);
    await finished(t.s);
  });

  it("R7: a root-owned folder every uid can write that isn't sticky is refused above P for the developer and as root's nearest folder; /tmp still works", async () => {
    const pub = `/tmp/izzy-ds-r16-pub-${process.pid}`;
    mkdirSync(pub);
    chmodSync(pub, 0o777);
    const open = (p: string, who: number) => `${p} can be written by any uid and isn't sticky, so another uid could swap what it holds; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${who} owns`;
    try {
      mkdirSync(path.join(pub, 'dev'));
      chown(path.join(pub, 'dev'), `${uid}:${gid}`);
      const said = (env: NodeJS.ProcessEnv, who: number) => assertStateHomeYours(env, 'linux', who).then(() => 'ok', (e: Error) => e.message);
      expect(await said({ XDG_CONFIG_HOME: path.join(pub, 'dev') }, uid)).toBe(open(pub, uid)); // above P
      expect(await said({ XDG_CONFIG_HOME: path.join(pub, 'root-cfg') }, 0)).toBe(open(pub, 0)); // root's nearest folder
      expect(existsSync(path.join(pub, 'root-cfg'))).toBe(false);
      expect(await said({ XDG_CONFIG_HOME: `/tmp/izzy-ds-r16-tmp-${process.pid}` }, uid)).toBe('ok');
    } finally {
      rmSync(pub, { recursive: true, force: true });
    }
  });
});

// Task 3, round 17 (task-3-round17.md): every way out izzy-ds prints is one that can finish, for the user who reads it. The
// follow helper (helpers/follow.ts) runs each printed way out exactly as printed, through `sh -c`, as the developer (a
// printed `sudo` through the real sudo: HOME reset, or kept as macOS does), and must finish within 6 hops, never repeating a
// message. Here, the shapes that need root, sudo or another uid; apply-follow.test.ts has the rest (run as the developer on
// each mount too).
describe.runIf(realSudo)('round 17: the ways out of the root and other-uid shapes, followed as printed, finish (V8, V6, V1, rows 3, 5 and 9)', { timeout: 300_000 }, () => {
  // the developer's own HOME, with a per-user folder of its own
  const devHome = () => {
    const h = tempDir('izzy-ds-r17-dev-');
    mkdirSync(path.join(h, '.config'), { recursive: true });
    chown(h, `${uid}:${gid}`);
    return h;
  };
  const followAs = (s: Setup, first: string, home: string, sudoHome: 'reset' | 'kept' = 'reset') =>
    followWays(s.g.root, first, {
      env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') },
      as: { uid, gid },
      sudo: true,
      sudoHome,
      fresh: (who) => {
        const d = tempDir('izzy-ds-r17-fresh-');
        chown(d, `${who}:${who === uid ? gid : who}`);
        return d;
      },
    });
  const izzyRuns = (t: Followed) => t.hops.filter((h) => /izzy-ds apply/.test(h.cmd)).length;
  // round 18: `finished` is checked, not taken on the helper's word: nothing pending, and a fresh `izzy-ds apply --rollback`
  // by the developer (a HOME of its own), followed, ends with exit 0 and names no --adopt (with nothing pending, a chown of
  // repo state another uid left, such as 1001's `.izzy-ds`, is rule 1(d)'s to name)
  const finishedWithin = async (t: Followed, n: number, s: Setup) => {
    expect(t.end, transcript(t)).toBe('finished');
    expect(izzyRuns(t), transcript(t)).toBeLessThanOrEqual(n);
    expect(t.messages.filter((m) => /by hand/.test(m)), transcript(t)).toEqual([]);
    expect(await pendingOf(s), transcript(t)).toBeNull();
    const again = await followAs(s, 'izzy-ds apply --rollback', devHome());
    expect([again.end, again.hops[again.hops.length - 1]!.code], transcript(again)).toEqual(['finished', 0]);
    expect(again.messages.join('\n'), transcript(again)).not.toContain('--adopt');
  };
  const rolledBack = async (s: Setup) => {
    expect([read(s, 'docs/x.md'), existsSync(path.join(s.g.root, 'docs/new')), await pendingOf(s)]).toEqual(['x\n', false, null]);
  };

  // V8: `sudo izzy-ds apply` in a root-owned checkout (rule (a) lets root work there), killed after 2 steps; root's record then
  // lost (`gone`: its whole per-user folder, as a discarded container's)
  async function rootsLost(gone: boolean): Promise<Setup> {
    const s = setup(false);
    chmodSync(path.dirname(s.g.root), 0o755); // a root-owned checkout others can read (/srv, /opt)
    expect(run(s, 'plan', { steps: [editX, createA], sudo: 'reset', xdg: null }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null }).ok).toBe('stopped after 2 step(s)');
    expect((await pendingOf(s))?.uid).toBe(0);
    if (gone) rmSync(ROOT_STATE, { recursive: true, force: true });
    else rmSync(path.join(ROOT_STATE, 'pending.json'));
    return s;
  }
  for (const [variant, first, hops] of [
    ['V8, as printed', (root: string) => `sudo ${pinned(root)} apply --rollback`, 2],
    ["V8, root's per-user folder gone", (root: string) => `sudo ${pinned(root)} apply --rollback`, 2],
    ["V8, from the developer's own --rollback", 'izzy-ds apply --rollback', 3],
    ['V8, the control: sudo … --adopt typed by hand', 'sudo izzy-ds apply --rollback --adopt', 2], // HOME kept: root sets a folder of its own first
  ] as const) {
    for (const home of ['reset', 'kept'] as const) {
      it(`row 3, ${variant} (sudo HOME ${home}): the --adopt way out names root; followed, it restores both files`, async () => {
        const s = await rootsLost(variant.includes('gone'));
        const t = await followAs(s, typeof first === 'string' ? first : first(s.g.root), devHome(), home);
        await finishedWithin(t, hops, s);
        expect(t.messages.join('\n')).not.toMatch(/: if that run, container or machine is gone for good, run izzy-ds apply --rollback --adopt$/m); // never to the developer alone
        await rolledBack(s);
        expect(ownerAndGroup(path.join(s.g.root, 'docs/x.md'))).toEqual([0, 0]); // root's checkout stays root's
      });
    }
  }

  it("row 3: the developer's own --adopt over root's transaction in root's checkout is refused with root's way out, nothing written", async () => {
    const s = await rootsLost(false);
    const said = run(s, 'cli-adopt', { xdg: path.join(devHome(), '.config') }).ok as { code: number; err: string };
    expect(said.code).toBe(2);
    expect(said.err).toContain(`, which uid ${uid} can't read; `);
    expect(said.err).toContain(`; ${rootAdopt(s.g.root)}\n`);
    expect(said.err).not.toContain('chown');
    expect(read(s, 'docs/x.md')).toBe('x2\n');
  });

  it("row 5, V6: another uid plants a transaction.json izzy-ds never wrote in a world-writable, non-sticky staging; every way out followed, docs/team.md stays", async () => {
    const s = setup();
    writeFileSync(path.join(s.g.root, 'docs/team.md'), 'the team file\n');
    chown(path.join(s.g.root, 'docs/team.md'), `${uid}:${gid}`);
    const staging = path.join(s.g.root, '.izzy-ds/staging');
    mkdirSync(staging, { recursive: true });
    chown(path.join(s.g.root, '.izzy-ds'), `${uid}:${gid}`);
    chmodSync(staging, 0o777); // world-writable, not sticky
    for (const p of [path.dirname(s.g.root), s.g.root, path.join(s.g.root, 'docs'), path.join(s.g.root, '.izzy-ds')]) chmodSync(p, 0o755);
    const as1001 = (cmd: string) => spawnSync('sh', ['-c', cmd], { uid: 1001, gid: 1001, encoding: 'utf8' });
    expect(as1001(`rm -f '${s.g.root}/docs/team.md'`).status).not.toBe(0); // other can't delete it itself
    const hex = 'c'.repeat(64);
    const forged = { version: 1, id: `sha256:${hex}`, startedAt: '2026-11-05T00:00:00.000Z', backups: { 'docs/team.md': null }, base: { 'docs/team.md': null }, manifest: null, folders: [], kit: [], journal: null, results: {}, modes: {} };
    expect(as1001(`mkdir -p '${staging}/${hex}/.izzy-ds' && printf '%s' '${JSON.stringify(forged)}' > '${staging}/${hex}/.izzy-ds/transaction.json'`).status).toBe(0);
    const t = await followAs(s, 'izzy-ds apply --rollback', s.g.home);
    await finishedWithin(t, 6, s);
    expect(read(s, 'docs/team.md')).toBe('the team file\n');
    expect(t.messages.join('\n')).not.toMatch(/restored 1 file/);
  });

  it("row 10, V1: --adopt over another uid's journal this run can't read is refused with that uid's way out, never a chown", async () => {
    const s = setup();
    mkdirSync(path.join(s.g.root, '.izzy-ds'));
    chown(path.join(s.g.root, '.izzy-ds'), `${uid}:${gid}`);
    const journal = path.join(s.g.root, JOURNAL_PATH);
    writeFileSync(journal, '{"version":1,"entries":[],"pending":null}\n', { mode: 0o600 }); // root's, as an older izzy-ds left it under umask 077
    const said = run(s, 'cli-adopt').ok as { code: number; err: string };
    expect(said).toEqual({
      code: 2,
      out: '',
      err:
        `izzy-ds apply: ${JOURNAL_PATH} belongs to root, and uid ${uid} can't read it: it may hold an apply in progress that root began; izzy-ds finishes a ` +
        `transaction only as the uid that began it, so nothing was changed: run sudo ${pinned(s.g.root)} apply --rollback; ${ELSEWHERE}\n`,
    });
  });

  it("row 9: other's (1001) transaction, its record lost, its folder one the developer can't read: --adopt names other's own --adopt; followed, it finishes", async () => {
    const s = setup();
    shareCheckout(s);
    const other = { uid: 1001, gid: 1001, home: tempDir('izzy-ds-other-home-') };
    chown(other.home, '1001:1001');
    const otherXdg = path.join(other.home, '.config');
    expect(run(s, 'plan', { steps: [editX, createA], as: other, xdg: otherXdg }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2, as: other, xdg: otherXdg }).ok).toBe('stopped after 2 step(s)');
    rmSync(path.join(otherXdg, 'izzy-ds', 'pending.json'));
    const t = await followAs(s, 'izzy-ds apply --rollback', s.g.home);
    await finishedWithin(t, 6, s);
    expect(t.messages.join('\n')).toContain(`run sudo -u other env XDG_CONFIG_HOME=${realpathSync.native(otherXdg)} ${pinned(s.g.root)} apply --rollback --adopt`);
    expect([read(s, 'docs/x.md'), existsSync(path.join(s.g.root, 'docs/new/a.md'))]).toEqual(['x\n', false]);
    expect(await pendingOf(s)).toBeNull();
  });

  // the root shapes of rounds 12 to 16, each followed from the developer's own `izzy-ds apply --rollback`
  for (const [name, build] of [
    ['X1: a sudo apply killed after 2 steps in the developer\'s checkout', async (s: Setup) => void expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null }).ok).toBe('stopped after 2 step(s)')],
    [
      "X3: root's transaction, its journal lost",
      async (s: Setup) => {
        expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null }).ok).toBe('stopped after 2 step(s)');
        rmSync(path.join(s.g.root, JOURNAL_PATH));
      },
    ],
    [
      "X2c: root's transaction from a container gone for good (the Docker Desktop shape)",
      async (s: Setup) => {
        const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
        const ctr = tempDir('izzy-ds-ctr-');
        const ctrEnv = { XDG_CONFIG_HOME: path.join(ctr, '.config') };
        chown(s.g.root, '0:0');
        await beginTransaction(s.g.root, plan, ctrEnv);
        for (const i of [0, 1]) await applyStepAt(s.g.root, plan, i, applyOpts({ ...s.g, env: ctrEnv }, plan));
        rmSync(ctr, { recursive: true, force: true });
        chown(s.g.root, `${uid}:${gid}`);
      },
    ],
    [
      'O2: the developer\'s transaction, its ~/.config then chowned to root',
      async (s: Setup) => {
        expect(run(s, 'killed', { killed: 2 }).ok).toBe('stopped after 2 step(s)');
        expect(spawnSync('chown', ['0:0', path.dirname(s.dir)]).status).toBe(0);
      },
    ],
    [
      'O3: the developer\'s transaction, its HOME then chowned to uid 1001',
      async (s: Setup) => {
        expect(run(s, 'killed', { killed: 2 }).ok).toBe('stopped after 2 step(s)');
        expect(spawnSync('chown', ['1001', s.g.home]).status).toBe(0);
      },
    ],
  ] as const) {
    it(`${name}: followed from the developer's own --rollback, it finishes`, async () => {
      const s = setup();
      expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
      await build(s);
      const home = name.startsWith('O') ? devHome() : s.g.home; // O2, O3: the developer's HOME is broken; it sets another as told
      const t = await followWays(s.g.root, 'izzy-ds apply --rollback', {
        env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: name.startsWith('O') ? s.g.env.XDG_CONFIG_HOME : path.join(home, '.config') },
        as: { uid, gid },
        sudo: true,
        fresh: () => devHome(),
      });
      await finishedWithin(t, 6, s);
      await rolledBack(s);
    });
  }

  // Round 18: the round-17 focused review's findings that need root, sudo or another uid (r17-review/findings.json).
  it("finding 1: other's (1001) transaction, its .izzy-ds 1001's at 0755 and its per-user folder gone: the developer is sent to 1001's own --adopt, never a chown, and nothing of the developer's is written", async () => {
    const s = setup();
    shareCheckout(s);
    const other = { uid: 1001, gid: 1001, home: tempDir('izzy-ds-other-home-') };
    chown(other.home, '1001:1001');
    const otherXdg = path.join(other.home, '.config');
    expect(run(s, 'plan', { steps: [editX, createA], as: other, xdg: otherXdg }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2, as: other, xdg: otherXdg }).ok).toBe('stopped after 2 step(s)');
    chmodSync(path.join(s.g.root, '.izzy-ds'), 0o755);
    expect(lstatSync(path.join(s.g.root, '.izzy-ds')).uid).toBe(1001);
    rmSync(path.join(otherXdg, 'izzy-ds'), { recursive: true, force: true });
    for (const d of [other.home, otherXdg]) chmodSync(d, 0o755); // the developer can see that 1001's folder is gone
    const t = await followAs(s, 'izzy-ds apply --rollback', s.g.home);
    await finishedWithin(t, 4, s);
    const said = t.messages.join('\n');
    expect(said).not.toContain('chown');
    expect(said).toContain(`run sudo -u other env XDG_CONFIG_HOME=${realpathSync.native(otherXdg)} ${pinned(s.g.root)} apply --rollback --adopt`);
    expect(existsSync(path.join(s.dir, 'pending.json')) ? readFileSync(path.join(s.dir, 'pending.json'), 'utf8') : '').not.toContain('listed');
    expect([read(s, 'docs/x.md'), existsSync(path.join(s.g.root, 'docs/new/a.md'))]).toEqual(['x\n', false]);
  });

  // the planted folder is 1001's in the developer's `.izzy-ds`: with no other uid's transaction pending (its owner.json claims
  // nothing), round 11's pre-check names the chown (rule 1(d)), as in V6; then the folder is unclaimed, listed and kept once
  it("finding 3: V6 with a planted owner.json naming the developer: it claims nothing; the walk lists it once and no run is sent back to --adopt", async () => {
    const s = setup();
    const staging = path.join(s.g.root, '.izzy-ds/staging');
    mkdirSync(staging, { recursive: true });
    chown(path.join(s.g.root, '.izzy-ds'), `${uid}:${gid}`);
    chmodSync(staging, 0o777); // world-writable, not sticky
    for (const p of [path.dirname(s.g.root), s.g.root, path.join(s.g.root, '.izzy-ds')]) chmodSync(p, 0o755);
    const hex = 'd'.repeat(64);
    const owner = { version: 1, id: `sha256:${hex}`, uid, gid, stateDir: s.dir };
    const as1001 = (cmd: string) => spawnSync('sh', ['-c', cmd], { uid: 1001, gid: 1001, encoding: 'utf8' });
    expect(as1001(`mkdir -p '${staging}/${hex}/.izzy-ds/docs' && printf '%s' '${JSON.stringify(owner)}' > '${staging}/${hex}/.izzy-ds/owner.json'`).status).toBe(0);
    const t = await followAs(s, 'izzy-ds apply --rollback', s.g.home);
    await finishedWithin(t, 3, s);
    expect(t.messages.filter((m) => m.includes('belongs to uid') || m.includes('holds an apply in progress')), transcript(t)).toEqual([]); // never claimed as a transaction
    expect(t.messages.at(-1), transcript(t)).toContain(`.izzy-ds/staging/${hex} holds copies from an apply that no record of this user's claims, in a folder this user can't mark kept; izzy-ds never takes it over`);
    expect(run(s, 'plan', { steps: [editX] }).ok).toMatch(/^sha256:/); // planning isn't blocked
    expect(existsSync(path.join(staging, hex, '.izzy-ds/owner.json'))).toBe(true); // never taken over or deleted
  });

  // PR #21 review (round 18's open point): a staging folder another uid planted, no record of the developer's claiming it,
  // is never in a chown: alone it never blocks, and beside other state another uid owns it is named on its own
  it("PR #21: a planted staging folder is never chowned: alone it never blocks; beside root's staging, only that folder is chowned, alone", async () => {
    const s = setup();
    const staging = path.join(s.g.root, '.izzy-ds/staging');
    mkdirSync(staging, { recursive: true });
    chown(path.join(s.g.root, '.izzy-ds'), `${uid}:${gid}`);
    expect(spawnSync('chown', ['0:0', staging]).status).toBe(0); // chown() is -R: keep root's staging
    chmodSync(staging, 0o777); // world-writable, not sticky; root's, as round 18's V6 leaves it
    for (const p of [path.dirname(s.g.root), s.g.root, path.join(s.g.root, '.izzy-ds')]) chmodSync(p, 0o755);
    const hex = 'e'.repeat(64);
    const forged = { version: 1, id: `sha256:${hex}`, startedAt: '2026-11-26T00:00:00.000Z', backups: { 'docs/x.md': null }, base: { 'docs/x.md': null }, manifest: null, folders: [], kit: [], journal: null, results: {}, modes: {} };
    const as1001 = (cmd: string) => spawnSync('sh', ['-c', cmd], { uid: 1001, gid: 1001, encoding: 'utf8' });
    expect(as1001(`mkdir -p '${staging}/${hex}/.izzy-ds' && printf '%s' '${JSON.stringify(forged)}' > '${staging}/${hex}/.izzy-ds/transaction.json'`).status).toBe(0);
    const t = await followAs(s, 'izzy-ds apply --rollback', s.g.home);
    await finishedWithin(t, 3, s);
    const chowns = t.messages.flatMap((m) => [...m.matchAll(/\((sudo chown [^)]*)\)/g)].map((x) => x[1]!));
    expect(chowns, transcript(t)).toEqual([`sudo chown ${uid} ${staging}`]); // root's staging alone, never -R over the planted folder
    expect(t.messages[0], transcript(t)).toContain(`holds a folder another uid owns that no record of yours claims (${path.join(staging, hex)}: uid 1001); izzy-ds leaves it out of the chown below and never takes it over`);
    expect(lstatSync(path.join(staging, hex)).uid).toBe(1001); // never taken over
    expect(run(s, 'plan', { steps: [editX] }).ok).toMatch(/^sha256:/); // alone, it never blocks planning
  });

  // PR #21 Opus review, finding 2: another uid's staging at 0700, which the developer can't list, holding a forged
  // transaction.json: never named in a chown -R (that would make the forged folder the developer's, so adoptable). It is
  // chowned alone; the next run lists it and leaves the planted folder out, and the walk finishes
  it("PR #21 finding 2: another uid's staging the developer can't list is chowned alone, never -R; the walk finishes", async () => {
    const s = setup();
    const state = path.join(s.g.root, '.izzy-ds');
    const staging = path.join(state, 'staging');
    const hex = 'f'.repeat(64);
    mkdirSync(path.join(staging, hex, '.izzy-ds'), { recursive: true });
    const forged = { version: 1, id: `sha256:${hex}`, startedAt: '2026-11-26T00:00:00.000Z', backups: { 'docs/x.md': null }, base: { 'docs/x.md': null }, manifest: null, folders: [], kit: [], journal: null, results: {}, modes: {} };
    writeFileSync(path.join(staging, hex, '.izzy-ds', 'transaction.json'), JSON.stringify(forged)); // test input: forged
    chown(state, `${uid}:${gid}`);
    chown(staging, '1001:1001'); // -R: staging and all it holds another uid's
    chmodSync(staging, 0o700);
    for (const p of [path.dirname(s.g.root), s.g.root, state]) chmodSync(p, 0o755);
    const t = await followAs(s, 'izzy-ds apply --rollback', s.g.home);
    await finishedWithin(t, 3, s);
    const chowns = t.messages.flatMap((m) => [...m.matchAll(/\((sudo chown [^)]*)\)/g)].map((x) => x[1]!));
    expect(chowns, transcript(t)).toEqual([`sudo chown ${uid} ${staging}`]);
    expect(chowns.some((c) => / -R /.test(c) && c.includes(staging)), transcript(t)).toBe(false);
    expect(t.messages[0], transcript(t)).toContain(`${staging} belongs to uid 1001 and izzy-ds can't list it yet, so it can't tell which folders in it are yours; the chown below takes that folder alone, never what it holds.`);
    expect(lstatSync(path.join(staging, hex)).uid).toBe(1001); // the forged folder is never taken over
    expect(lstatSync(path.join(staging, hex, '.izzy-ds', 'transaction.json')).uid).toBe(1001);
  });

  it("finding 4: under sudo -u other, other's lost transaction names other's own --adopt; the walk from the developer's --rollback takes 3 runs, never a plain --adopt", async () => {
    const s = setup();
    shareCheckout(s);
    const other = { uid: 1001, gid: 1001, home: tempDir('izzy-ds-other-home-') };
    chown(other.home, '1001:1001');
    const otherXdg = path.join(other.home, '.config');
    expect(run(s, 'plan', { steps: [editX, createA], as: other, xdg: otherXdg }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2, as: other, xdg: otherXdg }).ok).toBe('stopped after 2 step(s)');
    rmSync(path.join(otherXdg, 'izzy-ds', 'pending.json'));
    const t = await followAs(s, 'izzy-ds apply --rollback', s.g.home);
    await finishedWithin(t, 3, s);
    expect(t.messages.join('\n')).not.toMatch(/run izzy-ds apply --rollback --adopt/); // every --adopt names the uid that can finish it
    expect([read(s, 'docs/x.md'), existsSync(path.join(s.g.root, 'docs/new/a.md'))]).toEqual(['x\n', false]);
  });

  it("finding 5 (X1, row 4): a sudo apply in the developer's checkout, transaction.json one state ahead of root's record: root's --rollback reverts the apply's own change", async () => {
    const s = setup();
    expect(run(s, 'plan', { steps: [editX, createA] }).ok).toMatch(/^sha256:/);
    expect(run(s, 'killed', { killed: 2, sudo: 'reset', xdg: null }).ok).toBe('stopped after 2 step(s)');
    const id = (await pendingOf(s))!.id;
    const steps = path.join(s.g.root, stagingDir(id), '.izzy-ds/transaction.json');
    expect(lstatSync(steps).uid).toBe(uid); // root's writes there are the developer's (ownLikeFolder)
    // as a stop between recordResults' two writes leaves it: staging's copy holds a state of docs/x.md the record doesn't
    const t = JSON.parse(readFileSync(steps, 'utf8')) as { results: Record<string, string[]> };
    t.results['docs/x.md'] = [...(t.results['docs/x.md'] ?? []), sha256('x2\nnpm reformatted\n')];
    writeFileSync(steps, JSON.stringify(t, null, 2));
    writeFileSync(path.join(s.g.root, 'docs/x.md'), 'x2\nnpm reformatted\n');
    const walk = await followAs(s, `sudo ${pinned(s.g.root)} apply --rollback`, devHome());
    await finishedWithin(walk, 2, s);
    expect(walk.messages.join('\n')).not.toContain('kept your version');
    await rolledBack(s);
  });
});
