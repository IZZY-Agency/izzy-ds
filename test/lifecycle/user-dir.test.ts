import fs, { existsSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rm, stat, symlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { ensureUserStateDir, pendingRecordPath, renameRetrying, userStateDir } from '../../src/lifecycle/user-dir.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';

// Every directory below is a test input; the first block reads and writes nothing, the second only temp folders.
describe('userStateDir and pendingRecordPath', () => {
  it('prefers XDG_CONFIG_HOME on every platform', () => {
    expect(userStateDir({ XDG_CONFIG_HOME: '/x/config', HOME: '/home/u' }, 'linux')).toBe('/x/config/izzy-ds');
    expect(userStateDir({ XDG_CONFIG_HOME: 'C:\\x\\config', APPDATA: 'C:\\u\\AppData\\Roaming' }, 'win32')).toBe('C:\\x\\config\\izzy-ds');
  });
  it('uses APPDATA on Windows and ~/.config elsewhere', () => {
    expect(userStateDir({ APPDATA: 'C:\\u\\AppData\\Roaming' }, 'win32')).toBe('C:\\u\\AppData\\Roaming\\izzy-ds');
    expect(userStateDir({ HOME: '/home/u' }, 'linux')).toBe('/home/u/.config/izzy-ds');
    expect(userStateDir({ HOME: '/Users/u' }, 'darwin')).toBe('/Users/u/.config/izzy-ds');
  });
  it('ignores a relative XDG_CONFIG_HOME, and throws with no usable directory', () => {
    expect(userStateDir({ XDG_CONFIG_HOME: 'rel/config', HOME: '/home/u' }, 'linux')).toBe('/home/u/.config/izzy-ds');
    expect(() => userStateDir({}, 'linux')).toThrow(/XDG_CONFIG_HOME/);
    expect(() => userStateDir({ HOME: '/home/u' }, 'win32')).toThrow(/APPDATA/);
  });
  it('keeps the pending record beside the trust file', () => {
    expect(pendingRecordPath({ HOME: '/home/u' }, 'linux')).toBe('/home/u/.config/izzy-ds/pending.json');
    expect(path.win32.basename(pendingRecordPath({ APPDATA: 'C:\\u\\AppData\\Roaming' }, 'win32'))).toBe('pending.json');
  });
});

describe('the per-user folder is 0700 and owned by the user (round 8 follow-up)', () => {
  let home = '';
  beforeEach(async () => {
    home = tempDir('izzy-ds-user-');
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });
  const env = () => ({ XDG_CONFIG_HOME: path.join(home, 'config') });
  const modeOf = async (p: string) => (await stat(p)).mode & 0o777;

  it.skipIf(process.platform === 'win32')('recordPlan creates the folder with mode 0700', async () => {
    const root = await makeRepo({});
    try {
      await recordPlan(root, { digest: 'sha256:' + 'a'.repeat(64) } as Plan, env());
      expect(await modeOf(path.join(home, 'config', 'izzy-ds'))).toBe(0o700);
    } finally {
      await removeRepo(root);
    }
  });

  it.skipIf(process.platform === 'win32')('tightens an existing folder the user owns to 0700', async () => {
    const dir = path.join(home, 'config', 'izzy-ds');
    await mkdir(dir, { recursive: true, mode: 0o755 });
    await chmod(dir, 0o755);
    expect(await ensureUserStateDir(env())).toBe(dir);
    expect(await modeOf(dir)).toBe(0o700);
  });

  it.skipIf(process.platform === 'win32')("refuses a folder another user owns: PlanError('user-dir')", async () => {
    const dir = path.join(home, 'config', 'izzy-ds');
    await mkdir(dir, { recursive: true });
    const other = (await stat(dir)).uid + 1; // stands in for another user's uid
    await expect(ensureUserStateDir(env(), 'darwin', other)).rejects.toMatchObject({ code: 'user-dir' });
  });
});

describe('round 9: a symlinked state folder (M-8)', () => {
  it.skipIf(process.platform === 'win32')('refuses a state folder that is a symlink instead of chmod-ing its target', async () => {
    const home = tempDir('izzy-ds-user-');
    try {
      await mkdir(path.join(home, 'config'));
      await mkdir(path.join(home, 'elsewhere'), { mode: 0o755 });
      await chmod(path.join(home, 'elsewhere'), 0o755);
      await symlink(path.join(home, 'elsewhere'), path.join(home, 'config', 'izzy-ds'));
      await expect(ensureUserStateDir({ XDG_CONFIG_HOME: path.join(home, 'config') })).rejects.toMatchObject({ code: 'user-dir' });
      expect((await stat(path.join(home, 'elsewhere'))).mode & 0o777).toBe(0o755);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

// The Windows CI leg's first run: a released lock's rename failed with EPERM while another run read its owner record.
describe('renameRetrying', () => {
  // fs.promises.rename refusing `fails` times with `code`, then renaming; the calls are counted
  const refusing = async (fails: number, code: string, fn: () => Promise<void>): Promise<number> => {
    const real = fs.promises.rename;
    let calls = 0;
    fs.promises.rename = async (from, to) => {
      calls += 1;
      if (calls <= fails) throw Object.assign(new Error(`${code}: test input`), { code });
      return real(from, to);
    };
    syncBuiltinESMExports();
    try {
      await fn();
    } finally {
      fs.promises.rename = real;
      syncBuiltinESMExports();
    }
    return calls;
  };
  it('retries EPERM, EACCES and EBUSY on Windows until the rename goes through', async () => {
    const dir = tempDir('izzy-ds-rename-');
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      writeFileSync(path.join(dir, 'a'), code); // test input
      expect(await refusing(3, code, () => renameRetrying(path.join(dir, 'a'), path.join(dir, 'b'), 'win32'))).toBe(4);
      expect(existsSync(path.join(dir, 'b'))).toBe(true);
    }
  });
  it('never retries on another platform, nor another error on Windows', async () => {
    const dir = tempDir('izzy-ds-rename-');
    writeFileSync(path.join(dir, 'a'), 'a'); // test input
    const failed = (expected: string) => (e: unknown) => expect(e).toMatchObject({ code: expected });
    expect(await refusing(1, 'EPERM', () => renameRetrying(path.join(dir, 'a'), path.join(dir, 'b'), 'linux').then(() => expect.unreachable(), failed('EPERM')))).toBe(1);
    expect(await refusing(1, 'EXDEV', () => renameRetrying(path.join(dir, 'a'), path.join(dir, 'b'), 'win32').then(() => expect.unreachable(), failed('EXDEV')))).toBe(1);
    expect(existsSync(path.join(dir, 'a'))).toBe(true);
  });
});
