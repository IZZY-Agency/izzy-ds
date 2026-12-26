// Issue #107: the web adapter's process runner (src/adapters/web/rendered/spawn-runner.ts) settles within a bounded time
// after its limit, whatever holds the child's pipes open, and leaves nothing the process guard can end. This file lives in
// test/core because the Windows CI job runs only test/core, test/lifecycle and test/cli. The processes are test inputs
// (test/helpers/held-output-child.mjs); the limit is reached when they are ready, so a slow start is not measured.
import { describe, expect, it, vi } from 'vitest';
import { SETTLE_MARGIN_MS, spawnRunner } from '../../src/adapters/web/rendered/spawn-runner.js';
import { allGone, heldOutput, limitInHand, settled, STUCK_TEST_MS } from '../helpers/held-output.js';
import { gone } from '../helpers/processes.js';

const GRACE_MS = 1_000;
const start = (cmd: string[], limitMs?: number) => spawnRunner(cmd, process.cwd(), {}, GRACE_MS, limitMs);

describe('spawnRunner at its limit (issue #107)', () => {
  // POSIX: the helper leads a group of its own, so the group's end does not reach it. Windows: its parent has gone, so the
  // tree's end does not find it. Either way it lives on with the pipes, and only the bounded wait can settle the run.
  it('settles as timed out though a helper out of the guard\'s reach holds the pipes', async () => {
    const held = heldOutput();
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: true, exits: 0 }), limit.ms);
    const { leader, helper } = await held.ready();
    await allGone([leader]);
    limit.reach();
    expect(await settled(run)).toEqual({ code: null, stdout: 'started\n', stderr: '', timedOut: true });
    expect(gone(helper)).toBe(false); // it did hold them to the end
  }, STUCK_TEST_MS);

  // Windows: taskkill /T ends the child and its helper together. POSIX: the signal to the group does.
  it('ends the child and the helper in its tree', async () => {
    const held = heldOutput();
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: false }), limit.ms);
    const { leader, helper } = await held.ready();
    limit.reach();
    expect(await settled(run)).toMatchObject({ code: null, timedOut: true });
    expect(await allGone([leader, helper])).toBe(true);
    // its pipes closed with it, so the wait for them is over: no timer for it keeps izzy-ds up
    await new Promise((r) => setTimeout(r, 300));
    const set = vi.mocked(setTimeout).mock;
    const waits = set.results.filter((_, i) => set.calls[i]![1] === SETTLE_MARGIN_MS).map((r) => r.value as NodeJS.Timeout & { _destroyed: boolean });
    expect(waits.filter((t) => !t._destroyed)).toEqual([]);
  }, STUCK_TEST_MS);

  it.skipIf(process.platform === 'win32')('ends a child that ignores SIGTERM, once the grace period is over', async () => {
    const held = heldOutput();
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: true, deaf: true }), limit.ms);
    const { leader } = await held.ready();
    limit.reach();
    expect(await settled(run)).toMatchObject({ code: null, timedOut: true });
    expect(await allGone([leader])).toBe(true);
  }, STUCK_TEST_MS);

  it('a run that ends before its limit says so, with its code and output', async () => {
    const limit = limitInHand();
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    try {
      const ran = await settled(start([process.execPath, '-e', "process.stdout.write('done'); process.exitCode = 3;"], limit.ms));
      expect(ran).toEqual({ code: 3, stdout: 'done', stderr: '', timedOut: false });
      // a timer left behind would keep izzy-ds up until the limit
      const set = vi.mocked(setTimeout).mock;
      const own = set.results.filter((_, i) => set.calls[i]![1] === limit.ms).map((r) => r.value as NodeJS.Timeout);
      expect(own).toHaveLength(1);
      expect(clear).toHaveBeenCalledWith(own[0]);
    } finally {
      clear.mockRestore();
    }
  }, STUCK_TEST_MS);
});
