// Codex review of PR #21, findings A1-14 and A1-12: the per-user folder's checks and its lock takeover. The folders and
// files here are test inputs in temp folders.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { ensureUserStateDir, userStateDirIfAny, withUserStateLock } from '../../src/lifecycle/user-dir.js';

// the locks whose move away fails (test input, A1-12 below)
const stuck = new Set<string>();
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const rename = async (from: Parameters<typeof real.rename>[0], to: Parameters<typeof real.rename>[1]) => {
    if (stuck.has(String(from))) throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${String(from)}'`), { code: 'EBUSY' });
    return real.rename(from, to);
  };
  return { ...real, rename, default: { ...real, rename } };
});
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

describe('a regular file where the per-user folder belongs (A1-14)', () => {
  const planted = () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-codex-a-userdir-'));
    const env = process.platform === 'win32' ? { APPDATA: base } : { XDG_CONFIG_HOME: base };
    fs.writeFileSync(path.join(base, 'izzy-ds'), 'not a folder (test input)\n');
    return env;
  };
  // the Windows leg runs this on Windows itself; elsewhere it checks the same rule through the POSIX path
  it('is refused by the read-only check', async () => {
    await expect(userStateDirIfAny(planted())).rejects.toThrow(/is not a folder; move it away/);
  });
  it('is refused before a record is written', async () => {
    await expect(ensureUserStateDir(planted())).rejects.toThrow(/is not a folder; move it away/);
  });
});

// A1-12: a dead holder's lock that can't be moved away (a Windows sharing violation that outlasts renameRetrying's ten
// seconds) must end the run naming the lock, never start another takeover for ever. The failing rename is a test input:
// node:fs/promises' rename refuses that one move with EBUSY, as Windows does while another process holds the folder open.
describe("a dead holder's lock that can't be moved away (A1-12)", () => {
  it('is refused, naming the lock, instead of taken over again and again', async () => {
    const dir = fs.realpathSync.native(tempDir('izzy-ds-codex-a-lock-'));
    fs.chmodSync(dir, 0o700);
    const lock = path.join(dir, 'held.lock');
    fs.mkdirSync(lock, { mode: 0o700 });
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!; // a process that has exited
    fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: dead, startedAt: '2026-11-27T10:00:00.000Z', host: hostname() }) + '\n', { mode: 0o600 });
    stuck.add(lock);
    try {
      const run = withUserStateLock(dir, 'held', async () => 'taken');
      const outcome = await Promise.race([run.then((v) => `resolved ${v}`, (e: Error) => e.message), new Promise<string>((r) => setTimeout(() => r('still looping after 20 s'), 20_000))]);
      expect(outcome).toMatch(new RegExp(`${lock.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} .*can't be moved away`));
    } finally {
      stuck.delete(lock);
    }
  }, limit(30_000));
});
