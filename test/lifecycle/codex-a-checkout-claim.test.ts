import { spawnSync } from 'node:child_process';
import { chownSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, withApplyLock } from '../../src/lifecycle/user-dir.js';
import { draft, dropFixture, makeFixture, type Fixture } from './helpers/apply-fixture.js';

// Codex review A1-2: the apply lock lives in the per-user folder, so two runs with different XDG_CONFIG_HOME folders took
// two locks for one checkout, and both could read an empty journal before either published `pending`. withApplyLock now
// also holds a claim of the checkout itself, `.izzy-ds/apply.lock`. Every repo, folder, lock and pid below is a test input.
let f: Fixture;
let other: NodeJS.ProcessEnv; // a second shell's per-user folder for the same checkout
beforeEach(async () => {
  f = await makeFixture();
  other = { XDG_CONFIG_HOME: path.join(f.home, 'other-config') };
});
afterEach(async () => {
  await dropFixture(f);
});
const real = () => realpathSync.native(f.root);
const claimOf = () => path.join(real(), '.izzy-ds', 'apply.lock');
const steps = [{ kind: 'create' as const, path: 'docs/a.md', contents: 'a\n', owner: 'project' as const }];
// a claim as another izzy-ds run leaves it (test input)
function plantClaim(pid: number): void {
  mkdirSync(claimOf(), { recursive: true });
  writeFileSync(path.join(claimOf(), 'owner.json'), JSON.stringify({ pid, startedAt: '2026-11-27T09:00:00.000Z', host: hostname() }) + '\n');
}
// As root only (the Linux container of the sudo gate), with IZZY_SUDO_TEST_USER=<uid>:<gid> naming the developer's account.
const [devUid, devGid] = (process.env.IZZY_SUDO_TEST_USER ?? '').split(':').map(Number);
const asRoot = process.platform !== 'win32' && process.getuid?.() === 0 && Number.isInteger(devUid) && Number.isInteger(devGid) && devUid! > 0;
const goneProcess = () => spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited

describe('A1-2: one apply per checkout, whatever the per-user folder', () => {
  it('refuses a run with another XDG_CONFIG_HOME while the first holds the lock: apply, rollback and planning alike', async () => {
    let release!: () => void;
    let inside!: () => void;
    const entered = new Promise<void>((r) => (inside = r));
    const gate = new Promise<void>((r) => (release = r));
    const first = withApplyLock(real(), f.env, async () => {
      inside();
      await gate; // the first run is held inside its lock until the checks below are done
      return 'first';
    });
    await entered;
    let ran = false;
    const err = await withApplyLock(real(), other, async () => {
      ran = true;
    }).catch((e: unknown) => e);
    expect(ran).toBe(false);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({ code: 'locked' });
    expect((err as Error).message).toContain(String(process.pid));
    expect((err as Error).message).toContain(claimOf());
    await expect(rollbackPending(f.root, other)).rejects.toMatchObject({ code: 'locked' });
    await expect(finalizePlan(f.root, draft('init', steps), undefined, other)).rejects.toMatchObject({ code: 'locked' });
    release();
    expect(await first).toBe('first');
    expect(existsSync(claimOf())).toBe(false); // released with the per-user lock
    expect(await withApplyLock(real(), other, async () => 'second')).toBe('second');
    expect(existsSync(claimOf())).toBe(false);
  });

  it('releases the claim and the per-user lock when the run throws', async () => {
    await expect(withApplyLock(real(), f.env, async () => {
      expect(lstatSync(claimOf()).isDirectory()).toBe(true);
      throw new Error('a step failed');
    })).rejects.toThrow('a step failed');
    expect(existsSync(claimOf())).toBe(false);
    expect(existsSync(applyLockPath(real(), f.env))).toBe(false);
  });

  it('a refused claim releases the per-user lock it took first', async () => {
    plantClaim(process.ppid); // test input: a live process holds the checkout
    await expect(withApplyLock(real(), f.env, async () => 0)).rejects.toMatchObject({ code: 'locked' });
    expect(existsSync(applyLockPath(real(), f.env))).toBe(false);
    expect(existsSync(path.join(claimOf(), 'owner.json'))).toBe(true); // the live holder's claim stays
  });

  it('takes over a claim whose process is gone', async () => {
    plantClaim(goneProcess());
    expect(await withApplyLock(real(), other, async () => 'taken')).toBe('taken');
    expect(existsSync(claimOf())).toBe(false);
    expect(readdirSync(path.join(real(), '.izzy-ds')).filter((n) => n.startsWith('apply.lock'))).toEqual([]);
  });

  it('refuses a claim that is a symbolic link, never following it', async () => {
    const target = path.join(f.home, 'elsewhere');
    mkdirSync(target);
    mkdirSync(path.join(real(), '.izzy-ds'), { recursive: true });
    symlinkSync(target, claimOf());
    const err = await withApplyLock(real(), f.env, async () => 0).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'user-dir' });
    expect((err as Error).message).toContain('symbolic link');
    expect(readdirSync(target)).toEqual([]);
    expect(lstatSync(claimOf()).isSymbolicLink()).toBe(true);
    expect(existsSync(applyLockPath(real(), f.env))).toBe(false);
  });

  it('refuses a file at the claim; a .izzy-ds that is a link is never made into, and the run refuses it', async () => {
    mkdirSync(path.join(real(), '.izzy-ds'), { recursive: true });
    writeFileSync(claimOf(), 'not a lock\n');
    await expect(withApplyLock(real(), f.env, async () => 0)).rejects.toMatchObject({ code: 'user-dir' });
    const g = await makeFixture();
    try {
      const target = path.join(g.home, 'state-elsewhere');
      mkdirSync(target);
      symlinkSync(target, path.join(realpathSync.native(g.root), '.izzy-ds'));
      // no claim is made through it; the run's own check refuses it with its way out (restore the folder)
      await expect(rollbackPending(g.root, g.env)).rejects.toMatchObject({ code: 'ownership', message: expect.stringContaining('restore the folder') });
      expect(readdirSync(target)).toEqual([]);
    } finally {
      await dropFixture(g);
    }
  });

  it('makes .izzy-ds when the checkout has none (a first plan publication)', async () => {
    expect(existsSync(path.join(real(), '.izzy-ds'))).toBe(false);
    expect(await withApplyLock(real(), f.env, async () => existsSync(claimOf()))).toBe(true);
    expect(existsSync(claimOf())).toBe(false);
  });

  it.skipIf(process.getuid === undefined || process.platform === 'win32')(
    "another uid's live claim: refused naming that uid, never a chown or a delete of its state",
    async () => {
      plantClaim(process.ppid); // test input: the claim stands in for another user's (the run passes a uid that isn't its owner)
      const me = process.getuid!() + 1;
      const err = await withApplyLock(real(), f.env, async () => 0, me).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'locked' });
      const msg = (err as Error).message;
      expect(msg).toContain(`uid ${process.getuid!()}`);
      expect(msg).toContain(String(process.ppid));
      expect(msg).not.toMatch(/chown|delete|remove/);
      expect(existsSync(path.join(claimOf(), 'owner.json'))).toBe(true);
    },
  );

  it.skipIf(process.getuid === undefined || process.platform === 'win32')(
    "another uid's dead claim: never taken over by this uid, and the way out is that user's run",
    async () => {
      plantClaim(goneProcess());
      const me = process.getuid!() + 1;
      const err = await withApplyLock(real(), f.env, async () => 0, me).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'locked' });
      const msg = (err as Error).message;
      expect(msg).toContain(`uid ${process.getuid!()}`);
      expect(msg).not.toMatch(/chown|delete|remove/);
      expect(existsSync(path.join(claimOf(), 'owner.json'))).toBe(true);
    },
  );

  it('the claim folder and its owner record can be read by every user of the checkout (0755 / 0644)', async () => {
    if (process.platform === 'win32') return;
    await withApplyLock(real(), f.env, async () => {
      expect(lstatSync(claimOf()).mode & 0o777).toBe(0o755);
      expect(lstatSync(path.join(claimOf(), 'owner.json')).mode & 0o777).toBe(0o644);
    });
  });

  it.skipIf(!asRoot)("as root, the claim gets the owner of the checkout's .izzy-ds, so its user's next run can take it over", async () => {
    mkdirSync(path.join(real(), '.izzy-ds'), { recursive: true });
    for (const p of [real(), path.join(real(), '.izzy-ds')]) chownSync(p, devUid!, devGid!);
    await withApplyLock(real(), f.env, async () => {
      for (const p of [claimOf(), path.join(claimOf(), 'owner.json')]) expect([lstatSync(p).uid, lstatSync(p).gid]).toEqual([devUid, devGid]);
    });
    expect(existsSync(claimOf())).toBe(false);
  });
});
