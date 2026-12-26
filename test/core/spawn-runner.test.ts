// Issue #107: the web adapter's process runner (src/adapters/web/rendered/spawn-runner.ts) settles within a bounded time
// after its limit, whatever holds the child's pipes open, and leaves nothing the process guard can end. This file lives in
// test/core because the Windows CI job runs only test/core, test/lifecycle and test/cli. The processes are test
// inputs: node one-liners whose helper inherits their stdout and stderr and stays up for a minute.
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { SETTLE_MARGIN_MS, spawnRunner } from '../../src/adapters/web/rendered/spawn-runner.js';
import { limit } from '../helpers/limits.js';
import { gone } from '../helpers/processes.js';
import { tempDir } from '../helpers/temp.js';

const GRACE_MS = 1_000;
const LIMIT_MS = process.platform === 'win32' ? 20_000 : 2_000; // long enough for the child to start its helper in a slow spell (limits.ts)

/** A process that starts a helper on its own stdout and stderr, writes both pids to `file`, then stays up or exits. */
const leader = (file: string, how: { ownGroup: boolean; exits: boolean; deaf?: boolean }) => `
const { spawn } = require('node:child_process');
${how.deaf ? "process.on('SIGTERM', () => {});" : ''}
const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, detached: ${how.ownGroup} });
helper.unref();
require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify([process.pid, helper.pid]));
process.stdout.write('started\\n');
${how.exits ? '' : 'setInterval(() => {}, 1000);'}
`;

const pidsIn = (file: string): number[] => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as number[];
  } catch {
    return [];
  }
};
const allGone = async (pids: number[], ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end && !pids.every(gone); ) await new Promise((r) => setTimeout(r, 50));
  return pids.every(gone);
};

/** Runs `script` and `check`s what came of it; 'pending' when the runner has not settled long after it should have. */
async function run(how: Parameters<typeof leader>[1], check: (ran: Awaited<ReturnType<typeof spawnRunner>>, pids: number[]) => Promise<void>) {
  const file = path.join(tempDir('izzy-ds-runner-'), 'pids.json');
  let guard: NodeJS.Timeout | undefined;
  try {
    const ran = await Promise.race([
      spawnRunner([process.execPath, '-e', leader(file, how)], process.cwd(), {}, GRACE_MS, LIMIT_MS),
      new Promise<'pending'>((r) => { guard = setTimeout(() => r('pending'), limit(15_000)); }),
    ]);
    if (ran === 'pending') throw new Error('the runner is still pending');
    const pids = pidsIn(file);
    expect(pids).toHaveLength(2);
    await check(ran, pids);
  } finally {
    clearTimeout(guard);
    for (const pid of pidsIn(file)) {
      try {
        process.kill(pid, 'SIGKILL'); // the test's own processes, whatever the runner did
      } catch {
        // gone
      }
    }
  }
}

describe('spawnRunner at its limit (issue #107)', () => {
  // POSIX: the helper leads a group of its own, so the group's end does not reach it. Windows: its parent has gone, so the
  // tree's end does not find it. Either way it lives on with the pipes, and only the bounded wait can settle the run.
  it('settles as timed out though a helper out of the guard\'s reach holds the pipes', async () => {
    await run({ ownGroup: true, exits: true }, async (ran, [, helper]) => {
      expect(ran).toEqual({ code: null, stdout: 'started\n', stderr: '', timedOut: true });
      expect(gone(helper!)).toBe(false); // it did hold them to the end
    });
  }, limit(30_000));

  // Windows: taskkill /T ends the child and its helper together. POSIX: the signal to the group does.
  it('ends the child and the helper in its tree', async () => {
    const set = vi.spyOn(globalThis, 'setTimeout');
    try {
      await run({ ownGroup: false, exits: false }, async (ran, pids) => {
        expect(ran).toMatchObject({ code: null, timedOut: true });
        expect(await allGone(pids, 10_000)).toBe(true);
        // its pipes closed with it, so the wait for them is over: no timer for it keeps izzy-ds up
        await new Promise((r) => setTimeout(r, 300));
        const waits = set.mock.results.filter((_, i) => set.mock.calls[i]![1] === SETTLE_MARGIN_MS).map((r) => r.value as NodeJS.Timeout & { _destroyed: boolean });
        expect(waits.filter((t) => !t._destroyed)).toEqual([]);
      });
    } finally {
      set.mockRestore();
    }
  }, limit(30_000));

  it.skipIf(process.platform === 'win32')('ends a child that ignores SIGTERM, once the grace period is over', async () => {
    await run({ ownGroup: true, exits: false, deaf: true }, async (ran, [child]) => {
      expect(ran).toMatchObject({ code: null, timedOut: true });
      expect(await allGone([child!], 10_000)).toBe(true);
    });
  }, limit(30_000));

  it('a run that ends before its limit says so, with its code and output', async () => {
    const LONG_MS = limit(20_011); // a delay that only this run's limit has
    const [set, clear] = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'clearTimeout')];
    try {
      const ran = await spawnRunner([process.execPath, '-e', "process.stdout.write('done'); process.exitCode = 3;"], process.cwd(), {}, GRACE_MS, LONG_MS);
      expect(ran).toEqual({ code: 3, stdout: 'done', stderr: '', timedOut: false });
      // a timer left behind would keep izzy-ds up until the limit
      const own = set.mock.results.filter((_, i) => set.mock.calls[i]![1] === LONG_MS).map((r) => r.value as NodeJS.Timeout);
      expect(own).toHaveLength(1);
      expect(clear).toHaveBeenCalledWith(own[0]);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  }, limit(30_000));
});
