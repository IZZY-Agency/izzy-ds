import fs, { existsSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rm, stat, symlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { ensureUserStateDir, pendingRecordPath, readUserStateFile, renameRetrying, userStateDir, userStateDirIfAny } from '../../src/lifecycle/user-dir.js';
import { execFileSync } from 'node:child_process';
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

describe('review 1 of PR #67, T06: the per-user folder and its records are checked on what is read', () => {
  it.skipIf(process.platform === 'win32')('readUserStateFile refuses a record in a folder writable by its group, with the chmod remedy', async () => {
    const home = fs.realpathSync.native(tempDir('izzy-userdir-gw-'));
    const env = { XDG_CONFIG_HOME: home };
    const dir = await ensureUserStateDir(env, process.platform);
    writeFileSync(path.join(dir, 'trust.json'), '{}\n', { mode: 0o600 });
    await chmod(dir, 0o770);
    await expect(readUserStateFile(path.join(dir, 'trust.json'), 1024, process.platform, process.getuid?.(), env)).rejects.toThrow(
      /writable by group or others.*chmod 700/,
    );
    await chmod(dir, 0o700);
    expect(await readUserStateFile(path.join(dir, 'trust.json'), 1024, process.platform, process.getuid?.(), env)).toEqual({ text: '{}\n', tooLarge: false });
  });

  // review 2, X09: apply's readers swallow a refusal from userStateDirIfAny (apply.ts readPrivateCheckpoint), so the folder
  // check is not there: a group-writable folder must never make a private record read as absent
  it.skipIf(process.platform === 'win32')('userStateDirIfAny still returns a group-writable folder, as before this PR (review 2, X09)', async () => {
    const home = fs.realpathSync.native(tempDir('izzy-userdir-gw-'));
    const env = { XDG_CONFIG_HOME: home };
    const dir = await ensureUserStateDir(env, process.platform);
    await chmod(dir, 0o770);
    expect(await userStateDirIfAny(env, process.platform)).toBe(dir);
  });

  it.skipIf(process.platform === 'win32')('readUserStateFile refuses a link, even to a good record beside it, and checks the opened descriptor', async () => {
    const home = fs.realpathSync.native(tempDir('izzy-userdir-read-'));
    const env = { XDG_CONFIG_HOME: home };
    const dir = await ensureUserStateDir(env, process.platform);
    writeFileSync(path.join(dir, 'good.json'), '{}\n', { mode: 0o600 });
    await symlink(path.join(dir, 'good.json'), path.join(dir, 'linked.json'));
    await expect(readUserStateFile(path.join(dir, 'linked.json'), 1024, process.platform, process.getuid?.(), env)).rejects.toThrow(/symbolic link/);
    expect(await readUserStateFile(path.join(dir, 'missing.json'), 1024, process.platform, process.getuid?.(), env)).toBe('absent');
    expect(await readUserStateFile(path.join(dir, 'good.json'), 1024, process.platform, process.getuid?.(), env)).toEqual({ text: '{}\n', tooLarge: false });
    await chmod(path.join(dir, 'good.json'), 0o620);
    await expect(readUserStateFile(path.join(dir, 'good.json'), 1024, process.platform, process.getuid?.(), env)).rejects.toThrow(/writable by group or others/);
    await chmod(path.join(dir, 'good.json'), 0o600);
    expect(await readUserStateFile(path.join(dir, 'good.json'), 2, process.platform, process.getuid?.(), env)).toEqual({ text: '', tooLarge: true });
  });

  it.skipIf(process.platform === 'win32')('readUserStateFile never waits on a FIFO in a record\'s place', async () => {
    const home = fs.realpathSync.native(tempDir('izzy-userdir-fifo-'));
    const env = { XDG_CONFIG_HOME: home };
    const dir = await ensureUserStateDir(env, process.platform);
    execFileSync('mkfifo', [path.join(dir, 'fifo.json')]); // test input: a FIFO where a record would be
    await expect(readUserStateFile(path.join(dir, 'fifo.json'), 1024, process.platform, process.getuid?.(), env)).rejects.toThrow(/not a regular file/);
  });
});
