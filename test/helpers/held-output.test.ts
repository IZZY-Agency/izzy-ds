// The fixture itself: its processes end with their folder's lifeline, also those whose ids no test was told, and its
// teardown kills only what it knows to be its own.
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { allGone, HELD_OUTPUT_CHILD, heldOutput, STUCK_TEST_MS } from './held-output.js';
import { gone } from './processes.js';
import { tempDir } from './temp.js';

it('the processes that hold an output end when the lifeline goes, a deaf one and one in a group of its own too', async () => {
  const held = heldOutput([]);
  const [cmd, ...args] = held.leader({ ownGroup: true, deaf: true });
  spawn(cmd!, args, { stdio: 'ignore', windowsHide: true });
  const { leader, helper } = await held.ready();
  expect([gone(leader), gone(helper)]).toEqual([false, false]);
  rmSync(path.join(held.folder, 'lifeline'));
  expect(await allGone([leader, helper])).toBe(true);
}, STUCK_TEST_MS);

describe('the teardown', () => {
  const stubborn = (folder: string) => spawn(process.execPath, [HELD_OUTPUT_CHILD, 'stubborn', folder], { stdio: 'ignore', windowsHide: true });
  const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
  // vitest runs these last registered first: what is registered before the fixture sees what its teardown has done
  const afterTeardown = (look: () => void) => onTestFinished(look);

  it('leaves a process alone that has the id of one of its own, which has gone', async () => {
    let other: ChildProcess | undefined;
    afterTeardown(() => {
      const ran = running(other!) && !gone(other!.pid!);
      other!.kill('SIGKILL');
      expect(ran, 'the teardown killed a process of someone else').toBe(true);
    });
    const held = heldOutput([]);
    other = stubborn(tempDir('izzy-ds-other-')); // of the same program: only its folder tells it apart
    writeFileSync(path.join(held.folder, 'ready.json'), JSON.stringify({ leader: other.pid, helper: other.pid }));
    await held.ready();
  }, STUCK_TEST_MS);

  it.each(['leader', 'helper'])('kills its %s when it does not end with the lifeline', async (role) => {
    let own: ChildProcess | undefined;
    afterTeardown(() => {
      const ran = running(own!) && !gone(own!.pid!);
      own!.kill('SIGKILL');
      expect(ran, `the teardown left its ${role}`).toBe(false);
    });
    const children: ChildProcess[] = [];
    const held = heldOutput(children);
    own = stubborn(held.folder);
    if (role === 'leader') children.push(own); // known by its handle only
    else writeFileSync(path.join(held.folder, 'ready.json'), JSON.stringify({ leader: own.pid, helper: own.pid }));
  }, STUCK_TEST_MS);
});
