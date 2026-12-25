// Test-only: counts how often izzy-ds waits for a live holder of a lock, so a test can assert that a run never waited
// instead of timing it (issue #216: on a slow runner an apply's own work takes longer than the lock's whole wait).
import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers/promises';

export interface LockWaits {
  /** The waits so far. */
  readonly count: number;
  /** Puts the real pause back. */
  undo: () => void;
}

/**
 * Hooks the pause of src/lifecycle/user-dir.ts (`setTimeout` of node:timers/promises), as stopAt hooks node:fs/promises:
 * nothing in src/ knows of it. user-dir.ts pauses in two places: holdLock, between two looks at a lock a live process
 * holds, and renameRetrying, while Windows refuses a rename for a moment, which is no lock wait and isn't counted. The two
 * are told apart by the function that asks for the pause, and any other caller counts, so a renamed or new wait is never
 * missed (lock-waits.test.ts holds both). `onWait` runs before each counted pause; the pause itself stays as it is.
 */
export function countLockWaits(onWait: () => void = () => undefined): LockWaits {
  const real = timers.setTimeout;
  let count = 0;
  timers.setTimeout = ((...args: Parameters<typeof real>) => {
    const caller = (new Error().stack ?? '').split('\n')[2] ?? ''; // 0 is the message, 1 this function
    if (!/^\s*at renameRetrying \(/.test(caller)) {
      count += 1;
      onWait();
    }
    return real(...args);
  }) as typeof real;
  syncBuiltinESMExports();
  return {
    get count() {
      return count;
    },
    undo: () => {
      timers.setTimeout = real;
      syncBuiltinESMExports();
    },
  };
}
