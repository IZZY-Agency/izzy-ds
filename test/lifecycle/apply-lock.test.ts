import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { mkdir, utimes } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, withApplyLock } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

// Security review I-4: one apply (or rollback) per repo at a time. The lock is held in the per-user folder, keyed by the
// repo's real path; it is stale only when the process that holds it is gone, never because it is old. Every repo,
// plan and lock below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const steps = [
  { kind: 'run' as const, command: ['npm', 'install'], description: 'install' },
  { kind: 'create' as const, path: 'docs/a.md', contents: 'a\n', owner: 'project' as const },
];
// a lock as another izzy-ds process leaves it
async function plantLock(pid: number, startedAt: string): Promise<void> {
  const lock = applyLockPath(realpathSync.native(f.root), f.env);
  await mkdir(lock, { recursive: true });
  await writeRepoFile(lock, 'owner.json', JSON.stringify({ pid, startedAt, host: hostname() }) + '\n');
}

describe('I-4: one apply per repo at a time', () => {
  it('refuses a second apply and a rollback while one runs; the first ends fully applied', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    let release!: () => void;
    let running!: () => void;
    const started = new Promise<void>((r) => (running = r));
    const gate = new Promise<void>((r) => (release = r));
    const slow = fakeRunner(async () => {
      running();
      await gate; // a long npm install
      return 0;
    });
    const first = applyPlan(f.root, applyOpts(f, plan, { runner: slow.runner }));
    await started;
    const second = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: second.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({ code: 'locked' });
    expect((err as Error).message).toContain(String(process.pid));
    await expect(rollbackPending(f.root, f.env)).rejects.toMatchObject({ code: 'locked' });
    expect(second.calls).toEqual([]);
    release();
    expect((await first).status).toBe('applied');
    expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a\n');
    const journal = await loadJournal(f.root);
    expect(journal.entries).toHaveLength(1);
    expect(journal.pending).toBeNull();
    expect(existsSync(applyLockPath(realpathSync.native(f.root), f.env))).toBe(false); // released
  });

  it('takes over a lock whose process is gone', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    const gone = spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited
    await plantLock(gone, '2026-10-30T09:00:00.000Z');
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
  });

  it('never takes over a lock because it is old, while its process lives; and keeps the staging folder', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    await plantLock(process.ppid, '2020-01-01T00:00:00.000Z'); // test input: years old, held by a live process
    await writeRepoFile(f.root, `${stagingDir(plan.digest)}/docs/a.md`, 'the other apply staged this\n');
    const run = fakeRunner();
    await expect(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner }))).rejects.toMatchObject({ code: 'locked' });
    expect(run.calls).toEqual([]);
    expect(existsSync(path.join(f.root, stagingDir(plan.digest), 'docs/a.md'))).toBe(true);
    expect(existsSync(path.join(f.root, 'docs/a.md'))).toBe(false);
  });

  it('finalizePlan refuses while an apply holds the lock', async () => {
    await withApplyLock(realpathSync.native(f.root), f.env, async () => {
      await expect(finalizePlan(f.root, draft('init', steps, { packageManager: 'npm' }), undefined, f.env)).rejects.toMatchObject({ code: 'locked' });
    });
    expect((await finalizePlan(f.root, draft('init', steps, { packageManager: 'npm' }), undefined, f.env)).steps).toHaveLength(2);
  });
});

// A run frozen forever at one point stands in for one killed there: nothing after it ever runs, and the disk stays as it
// left it. The hooked rename never returns once `match` holds.
async function freezeAt(match: (from: string, to: string) => boolean, take: () => Promise<unknown>): Promise<void> {
  const fsp = fs.promises as unknown as { rename: (from: string, to: string) => Promise<void> };
  const real = fsp.rename;
  let hit = false;
  let signal!: () => void;
  const frozen = new Promise<void>((r) => (signal = r));
  fsp.rename = async (from, to) => {
    if (!hit && match(String(from), String(to))) {
      hit = true;
      signal();
      return new Promise<void>(() => undefined);
    }
    return real(from, to);
  };
  syncBuiltinESMExports();
  try {
    // until it freezes, however long the runner takes, or ends without having come by there
    await Promise.race([frozen, take().catch(() => undefined)]);
    expect(hit, 'the run reached the point it freezes at').toBe(true);
  } finally {
    fsp.rename = real;
    syncBuiltinESMExports();
  }
}

describe('follow-up: the apply lock is created with its owner in one rename', () => {
  const lockOf = () => applyLockPath(realpathSync.native(f.root), f.env);

  it('a run killed while it writes the owner record leaves no lock: the next apply proceeds', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    await freezeAt((_from, to) => path.basename(to) === 'owner.json', () => withApplyLock(realpathSync.native(f.root), f.env, async () => undefined));
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
  });

  it('a run killed between the owner write and the rename leaves no lock: the next apply proceeds', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    await freezeAt((_from, to) => to === lockOf(), () => withApplyLock(realpathSync.native(f.root), f.env, async () => undefined));
    expect(existsSync(lockOf())).toBe(false);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
  });

  it.skipIf(process.platform === 'win32')('holds its owner record at 0600, and sweeps the leftovers of crashed runs', async () => {
    const lock = lockOf();
    const state = path.dirname(lock);
    await mkdir(state, { recursive: true, mode: 0o700 });
    const gone = spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited
    const leftover = async (name: string, owner: number | null, ageMinutes: number) => {
      const dir = `${lock}.tmp-${name}`;
      await mkdir(dir);
      if (owner !== null) await writeRepoFile(dir, 'owner.json', JSON.stringify({ pid: owner, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n');
      const t = (Date.now() - ageMinutes * 60_000) / 1000;
      await utimes(dir, t, t);
    };
    await leftover('dead', gone, 0); // its process is gone: stale
    await leftover('old', null, 11); // no owner and older than 10 minutes: stale
    await leftover('young', null, 1); // no owner yet: a run may be writing it
    await leftover('live', process.ppid, 60); // a live process: never stale, whatever its age
    await withApplyLock(realpathSync.native(f.root), f.env, async () => {
      expect(statSync(path.join(lock, 'owner.json')).mode & 0o777).toBe(0o600);
    });
    const left = readdirSync(state).filter((n) => n.startsWith(`${path.basename(lock)}.tmp-`)).sort();
    expect(left).toEqual([`${path.basename(lock)}.tmp-live`, `${path.basename(lock)}.tmp-young`]);
    expect(existsSync(lock)).toBe(false);
  });
});

describe('round 3: the lock is released by rename, so its name is never ownerless', () => {
  const lockOf = () => applyLockPath(realpathSync.native(f.root), f.env);

  it('refuses a planted lock folder with no owner record, and never takes it over', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    const lock = lockOf();
    await mkdir(lock, { recursive: true }); // test input: planted, or left corrupt
    const message = `${lock} has no owner record; if no izzy-ds apply is running, delete it and re-run`;
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({ name: 'PlanError', code: 'user-dir', message });
    await expect(finalizePlan(f.root, draft('init', steps, { packageManager: 'npm' }), undefined, f.env)).rejects.toMatchObject({ code: 'user-dir', message });
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(path.join(f.root, 'docs/a.md'))).toBe(false);
  });

  it('a run killed right after its release rename leaves nothing that blocks the next apply', async () => {
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm' }));
    const lock = lockOf();
    const undo = selfReadsAsDead(); // the killed run's pid is gone
    try {
      const { stopped } = await stopAt([f.home, realpathSync.native(f.home)], { n: 1, after: true }, () => withApplyLock(realpathSync.native(f.root), f.env, async () => undefined), (op, args) => op === 'rename' && args[0] === lock);
      expect(stopped).toBe(true);
      expect(existsSync(lock)).toBe(false);
      // released by rename, owner record still inside; the name carries a random part (round 3, row 8)
      const released = readdirSync(path.dirname(lock)).filter((n) => new RegExp(`^${path.basename(lock)}\\.tmp-${process.pid}-[0-9a-f]{16}-released$`).test(n));
      expect(released).toHaveLength(1);
      expect(existsSync(path.join(path.dirname(lock), released[0]!, 'owner.json'))).toBe(true);
      expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
      expect(readdirSync(path.dirname(lock)).filter((n) => n.startsWith(path.basename(lock)))).toEqual([]);
    } finally {
      undo();
    }
  });

  // review of #282: the release's rename fails, and `then` happens to the lock before it is tried again
  const releaseFailing = async (times: number, then: (lock: string, away: string, tries: number) => void = () => {}) => {
    const lock = lockOf();
    const fsp = fs.promises as unknown as { rename: (from: string, to: string) => Promise<void> };
    const real = fsp.rename;
    let tries = 0;
    fsp.rename = async (from, to) => {
      if (from !== lock || !to.endsWith('-released')) return real(from, to);
      tries += 1;
      if (tries > times) return real(from, to);
      then(lock, to, tries);
      throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
    };
    syncBuiltinESMExports();
    try {
      const said = await withApplyLock(realpathSync.native(f.root), f.env, async () => 'done').catch((e: unknown) => e);
      return { said, tries, lock };
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
  };

  it('a release that fails for a moment is tried again', async () => {
    const { said, tries, lock } = await releaseFailing(3);
    expect({ said, tries }).toEqual({ said: 'done', tries: 4 });
    expect(existsSync(lock)).toBe(false);
  });

  it('one that goes on failing is said, and the lock stays', async () => {
    const { said, tries, lock } = await releaseFailing(Infinity);
    expect(said).toMatchObject({ code: 'EIO' });
    expect(tries).toBe(4);
    expect(existsSync(path.join(lock, 'owner.json'))).toBe(true);
  });

  it("one that failed, with another run's lock at the name since: that one is left alone", async () => {
    const theirs = JSON.stringify({ pid: process.ppid, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n'; // test input: a live holder
    const { said, tries, lock } = await releaseFailing(1, (at) => {
      fs.renameSync(at, `${at}.moved-by-test`);
      fs.mkdirSync(at);
      fs.writeFileSync(path.join(at, 'owner.json'), theirs);
    });
    expect({ said, tries }).toEqual({ said: 'done', tries: 1 });
    expect(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')).toBe(theirs);
  });

  // review 2 of #282: the rename took effect and the error came after it, at the first try and at the last
  it.each([1, 4])('one whose rename worked and still reported an error, at try %i: the lock is released, and the next run gets it at once', async (at) => {
    const { said, tries, lock } = await releaseFailing(at, (from, away, n) => void (n === at && fs.renameSync(from, away)));
    expect({ said, tries }).toEqual({ said: 'done', tries: at });
    expect(existsSync(lock)).toBe(false);
    const began = Date.now();
    expect(await withApplyLock(realpathSync.native(f.root), f.env, async () => 'next')).toBe('next');
    expect(Date.now() - began).toBeLessThan(5_000); // it would wait 10 s for a lock this process still held
  });

  it.each([1, 4])("the same at try %i, with another run's lock at the name since: that one is left alone", async (at) => {
    const theirs = JSON.stringify({ pid: process.ppid, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n'; // test input: a live holder
    const { said, tries, lock } = await releaseFailing(at, (from, away, n) => {
      if (n !== at) return;
      fs.renameSync(from, away);
      fs.mkdirSync(from);
      fs.writeFileSync(path.join(from, 'owner.json'), theirs);
    });
    expect({ said, tries }).toEqual({ said: 'done', tries: at });
    expect(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')).toBe(theirs);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('one that failed, and the lock can not be looked at then: it is not taken for released', async () => {
    const folder = path.dirname(lockOf());
    try {
      const { said, tries } = await releaseFailing(Infinity, () => fs.chmodSync(folder, 0o000));
      expect(said).toMatchObject({ code: 'EIO' });
      expect(tries).toBe(1);
    } finally {
      fs.chmodSync(folder, 0o700);
    }
    expect(existsSync(path.join(lockOf(), 'owner.json'))).toBe(true);
  });

  it('reads a lock swapped while its owner record is read again, never as ownerless', async () => {
    const lock = lockOf();
    const owner = JSON.stringify({ pid: process.ppid, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n'; // test input: a live holder
    await mkdir(lock, { recursive: true });
    await writeRepoFile(lock, 'owner.json', owner);
    const next = `${lock}.prepared`;
    await mkdir(next);
    await writeRepoFile(next, 'owner.json', owner);
    // the first holder releases (its folder leaves the name) right after its owner record was looked at, and the next
    // holder's folder takes the name right before the lock is looked at again
    const fsp = fs.promises as unknown as { lstat: (p: string, o?: unknown) => Promise<unknown> };
    const real = fsp.lstat;
    let step = 0;
    fsp.lstat = async (p, o) => {
      if (step === 1 && p === lock) {
        step = 2;
        fs.renameSync(next, lock);
      }
      const result = await real(p, o);
      if (step === 0 && p === path.join(lock, 'owner.json')) {
        step = 1;
        fs.renameSync(lock, `${lock}.released-by-test`);
      }
      return result;
    };
    syncBuiltinESMExports();
    try {
      await expect(finalizePlan(f.root, draft('init', steps, { packageManager: 'npm' }), undefined, f.env)).rejects.toMatchObject({ code: 'locked' });
    } finally {
      fsp.lstat = real;
      syncBuiltinESMExports();
    }
    expect(step).toBe(2);
  });

  it('50 take/release cycles across 4 processes, under a CPU stress child, never have two holders at once', async () => {
    const child = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers/lock-child.mjs');
    const log = path.join(f.home, 'holds.log');
    await mkdir(path.join(f.home, 'config'), { recursive: true });
    const stress = spawn(process.execPath, ['-e', 'for (;;) {}'], { stdio: 'ignore' }); // test input: a busy CPU
    try {
      const runs = [13, 13, 12, 12].map(
        (cycles) =>
          new Promise<number>((resolve) => {
            const p = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', child, realpathSync.native(f.root), path.join(f.home, 'config'), String(cycles), log], { stdio: ['ignore', 'ignore', 'inherit'] });
            p.on('close', (code) => resolve(code ?? 1));
          }),
      );
      expect(await Promise.all(runs)).toEqual([0, 0, 0, 0]);
    } finally {
      stress.kill('SIGKILL');
    }
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(100);
    let holder: string | null = null;
    for (const line of lines) {
      const [pid, what] = line.split(' ');
      if (what === 'in') {
        expect(holder, `${pid} took the lock while ${holder} held it`).toBeNull();
        holder = pid!;
      } else {
        expect(holder).toBe(pid);
        holder = null;
      }
    }
    expect(existsSync(lockOf())).toBe(false);
  }, 120_000);
});
