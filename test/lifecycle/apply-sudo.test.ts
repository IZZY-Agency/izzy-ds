import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, planned, type Fixture } from './helpers/apply-fixture.js';

// Task 3, round 11, rows 2 and 4 (task-3-round11.md): izzy-ds run under sudo, with real root-owned files. These run only as
// root (the Linux container of the round's gate), with IZZY_SUDO_TEST_USER=<uid>:<gid> naming the developer's account (the
// container's `node`). Root's runs are this process; the developer's are child processes (helpers/sudo-child.mjs) spawned
// with that uid and gid. Root's runs use the developer's per-user folder, as `sudo` with HOME kept does. Every repo, folder,
// plan and file below is a test input.
const [uid, gid] = (process.env.IZZY_SUDO_TEST_USER ?? '').split(':').map(Number) as [number, number];
const asRoot = process.platform !== 'win32' && process.getuid?.() === 0 && Number.isInteger(uid) && Number.isInteger(gid) && uid > 0;
const child = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers/sudo-child.mjs');
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' };
const createNested: ApplyStep = { kind: 'create', path: 'docs/new/sub/a.md', contents: 'a\n', owner: 'project' };

interface Setup {
  g: Fixture; // root's view: the repo, and the developer's per-user folder
  dir: string; // the per-user izzy-ds folder
}
// A repo holding docs/x.md and a home folder, both the developer's.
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
// One run as the developer: { ok } or { error }.
function asUser(s: Setup, step: 'plan' | 'apply' | 'rollback', steps: ApplyStep[] = []): { ok?: unknown; error?: string } {
  const payload = JSON.stringify({ step, root: s.g.root, xdg: s.g.env.XDG_CONFIG_HOME, draft: draft('init', steps) });
  const r = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', child, payload], {
    uid,
    gid,
    env: { PATH: process.env.PATH, HOME: s.g.home },
    cwd: s.g.home,
    encoding: 'utf8',
  });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as { ok?: unknown; error?: string };
}
// The way out a refusal names, run exactly as printed, as root (this process is root, so `sudo` is dropped), through sh.
function follow(message: string): string {
  const m = /\(sudo (chown -R .*)\), then run the command again$/.exec(message);
  expect(m, message).not.toBeNull();
  const r = spawnSync('sh', ['-c', m![1]!], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return m![1]!;
}
// A `sudo izzy-ds apply` killed after its first step wrote (root's run in this process).
async function killedAsRoot(s: Setup, plan: Plan): Promise<void> {
  await beginTransaction(s.g.root, plan, s.g.env);
  await applyStepAt(s.g.root, plan, 0, applyOpts(s.g, plan));
}
const read = (s: Setup, rel: string) => readFileSync(path.join(s.g.root, rel), 'utf8');
const ownerOf = (p: string) => lstatSync(p).uid;

describe.runIf(asRoot)('row 2: after a killed sudo apply, the one chown the refusal names leads to a finished rollback', () => {
  it("I-2: root planned and its apply was killed; the developer's --rollback names every root-owned path, and after it the rollback finishes", async () => {
    const s = setup();
    const plan = await planned(s.g, draft('init', [editX, createA])); // root's `sudo izzy-ds init`
    await killedAsRoot(s, plan);
    expect(ownerOf(s.dir)).toBe(0);
    expect(ownerOf(path.join(s.g.root, '.izzy-ds'))).toBe(0);
    const state = path.join(s.g.root, '.izzy-ds');
    expect(asUser(s, 'rollback')).toEqual({
      error:
        `${s.dir}, ${state} are owned by another user (uid 0), as a run under sudo leaves them; izzy-ds changes only what you own: ` +
        `make them yours (sudo chown -R ${uid} ${s.dir} ${state}), then run the command again`,
    });
    expect(read(s, 'docs/x.md')).toBe('x2\n'); // nothing was written
    follow(asUser(s, 'rollback').error!);
    expect(asUser(s, 'rollback')).toEqual({ ok: ['docs/x.md'] });
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(asUser(s, 'rollback')).toEqual({ ok: [] });
    expect(existsSync(path.join(state, 'staging'))).toBe(false);
    expect((await loadJournal(s.g.root)).pending).toBeNull();
  });

  it('I-2 with folders the killed apply created: the command names the outermost, and the rollback removes what the apply made', async () => {
    const s = setup();
    const plan = await planned(s.g, draft('init', [createNested, editX]));
    await killedAsRoot(s, plan); // docs/new, docs/new/sub and docs/new/sub/a.md are root's
    const state = path.join(s.g.root, '.izzy-ds');
    const made = path.join(s.g.root, 'docs/new');
    expect(ownerOf(path.join(made, 'sub'))).toBe(0);
    const r = asUser(s, 'rollback');
    expect(r).toEqual({
      error:
        `${s.dir}, ${state}, ${made} are owned by another user (uid 0), as a run under sudo leaves them; izzy-ds changes only what you own: ` +
        `make them yours (sudo chown -R ${uid} ${s.dir} ${state} ${made}), then run the command again`,
    });
    follow(r.error!);
    expect(asUser(s, 'rollback')).toEqual({ ok: ['docs/new/sub/a.md'] });
    expect(existsSync(made)).toBe(false);
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(asUser(s, 'rollback')).toEqual({ ok: [] });
  });

  it("the per-user folder given back already: the folders the apply created come from the developer's record", async () => {
    const s = setup();
    expect(asUser(s, 'plan', [createNested, editX]).ok).toMatch(/^sha256:/);
    chown(s.dir, '0'); // as 3799a80's refusal told the sudo run to
    const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
    await killedAsRoot(s, plan);
    chown(s.dir, `${uid}:${gid}`); // and the developer took the folder back, as that refusal then told them to
    const state = path.join(s.g.root, '.izzy-ds');
    const made = path.join(s.g.root, 'docs/new');
    const r = asUser(s, 'rollback');
    expect(r).toEqual({
      error:
        `${state}/journal.json, ${made} are owned by another user (uid 0), as a run under sudo leaves them; izzy-ds changes only what you own: ` +
        `make them yours (sudo chown -R ${uid} ${state} ${made}), then run the command again`,
    });
    follow(r.error!);
    expect(asUser(s, 'rollback')).toEqual({ ok: ['docs/new/sub/a.md'] });
    expect(existsSync(made)).toBe(false);
    expect(asUser(s, 'rollback')).toEqual({ ok: [] });
  });

  it("the variant where the developer planned first: .izzy-ds is theirs, the killed sudo apply's journal and staging are root's; after the command the clean-up finishes", async () => {
    const s = setup();
    expect(asUser(s, 'plan', [editX, createA]).ok).toMatch(/^sha256:/);
    // as 3799a80's refusal told the sudo run to (the M-2 message), the per-user folder was made root's; then it was killed
    chown(s.dir, '0');
    const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
    await killedAsRoot(s, plan);
    const state = path.join(s.g.root, '.izzy-ds');
    expect(ownerOf(state)).toBe(uid);
    expect(ownerOf(path.join(state, 'staging'))).toBe(0);
    // the entry root owns in each folder is named; the command gives back each whole folder
    const r = asUser(s, 'rollback');
    expect(r).toEqual({
      error:
        `${s.dir}, ${state}/journal.json are owned by another user (uid 0), as a run under sudo leaves them; izzy-ds changes only what you own: ` +
        `make them yours (sudo chown -R ${uid} ${s.dir} ${state}), then run the command again`,
    });
    follow(r.error!);
    expect(asUser(s, 'rollback')).toEqual({ ok: ['docs/x.md'] });
    expect(existsSync(path.join(state, 'staging'))).toBe(false); // the clean-up finished
    expect(asUser(s, 'rollback')).toEqual({ ok: [] });
    expect(asUser(s, 'apply')).toEqual({ ok: { status: 'applied', applied: 2, conflicts: [], ran: [], next: [] } });
    expect(read(s, 'docs/x.md')).toBe('x2\n');
  });
});

describe.runIf(asRoot)('row 2: a record in the per-user folder that a run under sudo left root\'s', () => {
  it("the developer's folder is theirs but their plan record is root's: the command gives back the folder, and the apply then works", async () => {
    const s = setup();
    expect(asUser(s, 'plan', [editX]).ok).toMatch(/^sha256:/);
    const record = path.join(s.dir, readdirSync(s.dir).find((n) => n.startsWith('plans-'))!);
    chown(record, '0'); // as an older izzy-ds run under sudo left it
    const r = asUser(s, 'apply');
    expect(r).toEqual({
      error:
        `${record} is owned by another user (uid 0), as a run under sudo leaves it; izzy-ds changes only what you own: ` +
        `make it yours (sudo chown -R ${uid} ${s.dir}), then run the command again`,
    });
    follow(r.error!);
    expect(asUser(s, 'apply')).toEqual({ ok: { status: 'applied', applied: 1, conflicts: [], ran: [], next: [] } });
  });
});

describe.runIf(asRoot)('row 4: under sudo, the refusal says to run izzy-ds as the owner, never to chown it to root', () => {
  it("M-2: the developer planned; `sudo izzy-ds apply` refuses, changes nothing, and the developer's own apply then works", async () => {
    const s = setup();
    expect(asUser(s, 'plan', [editX]).ok).toMatch(/^sha256:/);
    const plan = JSON.parse(read(s, '.izzy-ds/plan.json')) as Plan;
    const refusal = `izzy-ds is running as root (under sudo?) but ${s.dir} belongs to uid ${uid}; run izzy-ds as that user, without sudo`;
    expect(await applyPlan(s.g.root, applyOpts(s.g, plan, { consented: true })).catch((e: Error) => e.message)).toBe(refusal);
    expect(await rollbackPending(s.g.root, s.g.env).catch((e: Error) => e.message)).toBe(refusal);
    // a planning run as root in the developer's folder: the same, from the per-user folder's own check
    expect(await planned(s.g, draft('init', [editX], { phase: 'again' })).catch((e: Error) => e.message)).toBe(refusal);
    expect(ownerOf(s.dir)).toBe(uid);
    expect(read(s, 'docs/x.md')).toBe('x\n');
    expect(asUser(s, 'apply')).toEqual({ ok: { status: 'applied', applied: 1, conflicts: [], ran: [], next: [] } });
    expect(read(s, 'docs/x.md')).toBe('x2\n');
  });

  it("under sudo, a developer's file inside root's own state is named as theirs", async () => {
    const s = setup(false); // all root's: a run under sudo that made everything
    const plan = await planned(s.g, draft('init', [editX]));
    chown(path.join(s.g.root, '.izzy-ds/plan.json'), `${uid}:${gid}`);
    const file = path.join(s.g.root, '.izzy-ds/plan.json');
    expect(await applyPlan(s.g.root, applyOpts(s.g, plan, { consented: true })).catch((e: Error) => e.message)).toBe(
      `izzy-ds is running as root (under sudo?) but ${file} belongs to uid ${uid}; run izzy-ds as that user, without sudo`,
    );
  });

  it("under sudo, a planning run whose plan record is the developer's names that record, not a chown", async () => {
    const s = setup(false);
    await planned(s.g, draft('init', [editX]));
    const record = path.join(s.dir, readdirSync(s.dir).find((n) => n.startsWith('plans-'))!);
    chown(record, `${uid}:${gid}`);
    expect(await planned(s.g, draft('init', [editX], { phase: 'again' })).catch((e: Error) => e.message)).toBe(
      `izzy-ds is running as root (under sudo?) but ${record} belongs to uid ${uid}; run izzy-ds as that user, without sudo`,
    );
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
