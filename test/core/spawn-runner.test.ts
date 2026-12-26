// Issue #107: the web adapter's process runner (src/adapters/web/rendered/spawn-runner.ts) settles within a bounded time
// after its limit, whatever holds the child's pipes open, and leaves nothing the process guard can end. This file lives in
// test/core because the Windows CI job runs only test/core, test/lifecycle and test/cli. The processes are test inputs
// (test/helpers/held-output-child.mjs); the limit is reached when they are ready, so a slow start is not measured.
import type { ChildProcess } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTLE_MARGIN_MS, spawnRunner } from '../../src/adapters/web/rendered/spawn-runner.js';
import { allGone, heldOutput, limitInHand, refuseKills, settled, STUCK_TEST_MS } from '../helpers/held-output.js';
import { gone } from '../helpers/processes.js';
import { startedChildren as children } from '../helpers/started-children.js';

// each child the runner starts, so that a test can deny its kill and see what the runner left on it, and the teardown end it
vi.mock('node:child_process', async (real) => (await import('../helpers/started-children.js')).recording(await real()));
beforeEach(() => {
  children.length = 0;
});

const GRACE_MS = 1_000;
const start = (cmd: string[], limitMs?: number) => spawnRunner(cmd, process.cwd(), {}, GRACE_MS, limitMs);

describe('spawnRunner at its limit (issue #107)', () => {
  // POSIX: the helper leads a group of its own, so the group's end does not reach it. Windows: its parent has gone, so the
  // tree's end does not find it. Either way it lives on with the pipes, and only the bounded wait can settle the run.
  it('once the child has exited the pipes get a bounded wait: its own exit code, no timeout, and that the output was held', async () => {
    const held = heldOutput(children);
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: true, exits: 3 }), limit.ms); // the limit is never reached
    const { helper } = await held.ready();
    expect(await settled(run)).toEqual({ code: 3, stdout: 'started\n', stderr: '', timedOut: false, outputHeld: true, error: null, notStopped: null });
    expect(gone(helper)).toBe(false); // it did hold them to the end
  }, STUCK_TEST_MS);

  it('so does a run without a limit, as Playwright\'s', async () => {
    const held = heldOutput(children);
    const run = start(held.leader({ ownGroup: true, exits: 0 }));
    await held.ready();
    expect(await settled(run)).toMatchObject({ code: 0, timedOut: false, outputHeld: true });
  }, STUCK_TEST_MS);

  it.skipIf(process.platform === 'win32')('a timeout whose helper left the group says that the output was held', async () => {
    const held = heldOutput(children);
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: true }), limit.ms);
    const { leader, helper } = await held.ready();
    limit.reach();
    expect(await settled(run)).toMatchObject({ code: null, timedOut: true, outputHeld: true });
    expect([gone(leader), gone(helper)]).toEqual([true, false]);
  }, STUCK_TEST_MS);

  // Windows: taskkill /T ends the child and its helper together. POSIX: the signal to the group does.
  it('ends the child and the helper in its tree', async () => {
    const held = heldOutput(children);
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: false }), limit.ms);
    const { leader, helper } = await held.ready();
    limit.reach();
    expect(await settled(run)).toMatchObject({ code: null, timedOut: true, outputHeld: false });
    expect(await allGone([leader, helper])).toBe(true);
    // its pipes closed with it, so the wait for them is over: no timer for it keeps izzy-ds up
    await new Promise((r) => setTimeout(r, 300));
    const set = vi.mocked(setTimeout).mock;
    const waits = set.results.filter((_, i) => set.calls[i]![1] === SETTLE_MARGIN_MS).map((r) => r.value as NodeJS.Timeout & { _destroyed: boolean });
    expect(waits.filter((t) => !t._destroyed)).toEqual([]);
  }, STUCK_TEST_MS);

  it.skipIf(process.platform === 'win32')('ends a child that ignores SIGTERM, once the grace period is over', async () => {
    const held = heldOutput(children);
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
      expect(ran).toEqual({ code: 3, stdout: 'done', stderr: '', timedOut: false, outputHeld: false, error: null, notStopped: null });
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

describe('spawnRunner: an error of a child that runs (review 1 of #279, ruling 2)', () => {
  /** What the runner left on its child: open streams, or listeners beside the process guard's own. */
  const leftOn = (child: ChildProcess) => ({
    open: [child.stdout!, child.stderr!].filter((s) => !s.destroyed).length,
    data: child.stdout!.listenerCount('data') + child.stderr!.listenerCount('data'),
    close: child.listenerCount('close'),
    error: child.listenerCount('error'),
  });
  const NOTHING = { open: 0, data: 0, close: 0, error: 1 }; // the guard keeps its one listener for errors

  it('goes through the bounded end, and is kept for the caller', async () => {
    const held = heldOutput(children);
    const run = start(held.leader({ ownGroup: false, exitsWellOnTerm: true })); // a run that was ended has no code of its own
    const { leader, helper } = await held.ready();
    children[0]!.emit('error', new Error('test input: the child had an error'));
    expect(await settled(run)).toEqual({ code: null, stdout: 'started\n', stderr: '\ntest input: the child had an error', timedOut: false, outputHeld: false, error: 'test input: the child had an error', notStopped: null });
    expect(leftOn(children[0]!)).toEqual(NOTHING);
    expect(await allGone([leader, helper])).toBe(true);
  }, STUCK_TEST_MS);

  it.skipIf(process.platform === 'win32')('a kill that is denied does not settle a timeout before its bounded end, nor leave its streams', async () => {
    const held = heldOutput(children);
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: false }), limit.ms);
    await held.ready();
    const child = children[0]!;
    refuseKills(child);
    const at = performance.now();
    limit.reach();
    expect(await settled(run)).toEqual({ code: null, stdout: 'started\n', stderr: '\nkill EPERM', timedOut: true, outputHeld: true, error: null, notStopped: 'kill EPERM' });
    expect(performance.now() - at).toBeGreaterThanOrEqual(GRACE_MS);
    expect(leftOn(child)).toEqual(NOTHING);
    // it still runs, and does not keep izzy-ds up (whose exit ends it: the guard)
    expect((child as unknown as { _handle: { hasRef: () => boolean } })._handle.hasRef()).toBe(false);
  }, STUCK_TEST_MS);

  it('a child that cannot start settles at once with why', async () => {
    const limit = limitInHand();
    const ran = await settled(start(['izzy-ds-test-no-such-program'], limit.ms));
    expect(ran).toMatchObject({ code: null, timedOut: false, outputHeld: false, stderr: expect.stringMatching(/ENOENT/) });
    expect(leftOn(children[0]!)).toEqual(NOTHING);
  }, STUCK_TEST_MS);
});

describe('spawnRunner: the first reason to stop decides (review 2 of #279, ruling 1)', () => {
  const had = 'test input: the child had an error';

  it('an error that began the stop is what the result says, though the limit passes while it is under way', async () => {
    const held = heldOutput(children);
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: false, deaf: true }), limit.ms);
    await held.ready();
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    try {
      children[0]!.emit('error', new Error(had));
      const set = vi.mocked(setTimeout).mock;
      const own = set.results.filter((_, i) => set.calls[i]![1] === limit.ms).map((r) => r.value as NodeJS.Timeout);
      expect(clear.mock.calls.map(([t]) => t), 'the limit still runs while the child is stopped').toContain(own[0]);
    } finally {
      clear.mockRestore();
    }
    limit.reach();
    expect(await settled(run)).toMatchObject({ code: null, timedOut: false, error: had, notStopped: null });
  }, STUCK_TEST_MS);

  it.skipIf(process.platform === 'win32')('an error that began the stop and the refusal of the stop are both kept', async () => {
    const held = heldOutput(children);
    const run = start(held.leader({ ownGroup: false }));
    await held.ready();
    refuseKills(children[0]!);
    children[0]!.emit('error', new Error(had));
    expect(await settled(run)).toMatchObject({ code: null, timedOut: false, outputHeld: true, error: had, notStopped: 'kill EPERM' });
  }, STUCK_TEST_MS);

  it.skipIf(process.platform === 'win32')('a child that has ended after a refused signal was stopped', async () => {
    const held = heldOutput(children);
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: false }), limit.ms);
    await held.ready();
    refuseKills(children[0]!, 'SIGTERM');
    limit.reach();
    expect(await settled(run)).toMatchObject({ timedOut: true, outputHeld: false, error: null, notStopped: null, stderr: '\nkill EPERM' });
  }, STUCK_TEST_MS);

  it.skipIf(process.platform === 'win32')('a child that does not end, though no signal was refused, was not stopped', async () => {
    const held = heldOutput(children);
    const limit = limitInHand();
    const run = start(held.leader({ ownGroup: false }), limit.ms);
    await held.ready();
    const real = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => (pid < 0 ? true : real(pid, signal))); // no signal has an effect
    try {
      limit.reach();
      expect(await settled(run)).toMatchObject({ timedOut: true, outputHeld: true, notStopped: 'it did not end' });
    } finally {
      kill.mockRestore();
    }
  }, STUCK_TEST_MS);
});
