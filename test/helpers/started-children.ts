// Test-only: the handles of the children the code under test starts, for the teardown of held-output.ts and for what a test
// asks of a child. A test file that wants them mocks node:child_process with `recording`:
//   vi.mock('node:child_process', async (real) => (await import('../helpers/started-children.js')).recording(await real()));
import type { ChildProcess } from 'node:child_process';

type Module = typeof import('node:child_process');

/** Each child of this test file, in the order they were started. */
export const startedChildren: ChildProcess[] = [];

/** The real module, whose `spawn` also notes the child. */
export const recording = (real: Module): Module => ({ ...real, spawn: ((...args: Parameters<Module['spawn']>) => {
  const child = real.spawn(...args);
  startedChildren.push(child);
  return child;
}) as Module['spawn'] });
