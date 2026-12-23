// PR #47 review W02: on Windows, where there are no process groups, the stop-signal guard ends a tracked child's whole
// process tree with Windows' own `taskkill /pid <pid> /T /F`, run by its absolute path in the system directory, never
// through PATH. This file lives in test/core because the Windows CI job runs only test/core, test/lifecycle and
// test/cli; the guard itself is src/core/process-guard.ts. The child and grandchild are test inputs: node
// one-liners that write their pids and stay up.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { signalGroup, treeKillCommand } from '../../src/core/process-guard.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};
const waitFor = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await new Promise((r) => setTimeout(r, 50));
  return ok();
};

describe('the tree kill on Windows (W02)', () => {
  it('is taskkill from the system directory, by absolute path, for the whole tree, forced', () => {
    expect(treeKillCommand(4242, { SystemRoot: 'D:\\Win' })).toEqual(['D:\\Win\\System32\\taskkill.exe', ['/pid', '4242', '/T', '/F']]);
    expect(treeKillCommand(4242, { windir: 'C:\\WINDOWS' })![0]).toBe('C:\\WINDOWS\\System32\\taskkill.exe');
    // a system directory that isn't an absolute Windows path is never used: nothing is run through PATH
    expect(treeKillCommand(4242, { SystemRoot: 'Windows' })).toBeNull();
    expect(treeKillCommand(4242, {})).toBeNull();
  });

  it.runIf(process.platform === 'win32')('ends a child and the grandchild it started', async () => {
    const dir = tempDir('izzy-ds-tree-');
    const pids = (name: string) => path.join(dir, name);
    const grand = `require('node:fs').writeFileSync(${JSON.stringify(pids('grand'))}, String(process.pid)); setInterval(() => {}, 1000)`;
    const child = spawn(process.execPath, ['-e', `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grand)}], { stdio: 'ignore' }); require('node:fs').writeFileSync(${JSON.stringify(pids('child'))}, String(process.pid)); setInterval(() => {}, 1000)`], { stdio: 'ignore', windowsHide: true });
    const read = (name: string) => {
      try {
        return Number(readFileSync(pids(name), 'utf8'));
      } catch {
        return 0;
      }
    };
    expect(await waitFor(() => read('child') > 0 && read('grand') > 0, 10_000)).toBe(true);
    const [c, g] = [read('child'), read('grand')];
    try {
      signalGroup(child, 'SIGKILL');
      expect(await waitFor(() => !alive(c) && !alive(g), 10_000)).toBe(true);
    } finally {
      for (const pid of [c, g]) if (alive(pid)) process.kill(pid);
    }
  }, limit(30_000));
});
