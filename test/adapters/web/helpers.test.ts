// The rendered tests' port lock (helpers.ts; Plan 4 Task 12, round 2, row 10): a waiter gives up no earlier than the
// tests that take the lock time out, so a run that holds the port for long never fails the other file's lock first.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquirePortLock, PORT_WAIT_MS } from './helpers.js';

// test input: the lock's name only (port 1 is never listened on by a test)
const PORT = 1;

afterEach(() => {
  vi.useRealTimers();
});

describe('acquirePortLock', () => {
  it('waits PORT_WAIT_MS (900 s), the time the tests that hold the lock may take', async () => {
    const releaseHolder = await acquirePortLock(PORT);
    let release: (() => void) | undefined;
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
      let failed: unknown;
      const waiting = acquirePortLock(PORT).then((r) => {
        release = r;
      }, (err: unknown) => {
        failed = err;
      });
      await vi.advanceTimersByTimeAsync(800_000); // past the old 600 s, inside 900 s
      expect(failed).toBeUndefined();
      expect(release).toBeUndefined();
      releaseHolder();
      await vi.advanceTimersByTimeAsync(1_000);
      await waiting;
      expect(failed).toBeUndefined();
      expect(release).toBeTypeOf('function');
      expect(PORT_WAIT_MS).toBe(900_000); // the tests pass it as their own timeout too
    } finally {
      vi.useRealTimers();
      release?.();
      releaseHolder();
    }
  });
});
