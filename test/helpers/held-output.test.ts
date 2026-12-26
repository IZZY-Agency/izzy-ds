// The fixture itself: its processes end with their folder's lifeline, also those whose ids no test was told.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { allGone, heldOutput, STUCK_TEST_MS } from './held-output.js';
import { gone } from './processes.js';

it('the processes that hold an output end when the lifeline goes, a deaf one and one in a group of its own too', async () => {
  const held = heldOutput();
  const [cmd, ...args] = held.leader({ ownGroup: true, deaf: true });
  spawn(cmd!, args, { stdio: 'ignore', windowsHide: true });
  const { leader, helper } = await held.ready();
  expect([gone(leader), gone(helper)]).toEqual([false, false]);
  rmSync(path.join(held.folder, 'lifeline'));
  expect(await allGone([leader, helper])).toBe(true);
}, STUCK_TEST_MS);
