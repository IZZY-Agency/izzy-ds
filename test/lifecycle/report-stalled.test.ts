// Review 2 of #335: a report whose rendering stalls (it reads the config) past its time is never written later. The gate below
// stands for a file system that doesn't answer; every repo and plan here is a test input.
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { fakeIO } from '../support/repo.js';
import { dropFixture, makeFixture, releaseStops, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { REPORTS } from './helpers/report-cases.js';

const gate = vi.hoisted(() => ({ held: null as Promise<void> | null, waiting: 0 }));
vi.mock('../../src/cli/commands/init.js', async (original) => {
  const real = await original<typeof import('../../src/cli/commands/init.js')>();
  return {
    ...real,
    printedTexts: async (...args: Parameters<typeof real.printedTexts>) => {
      gate.waiting++;
      await gate.held;
      return real.printedTexts(...args);
    },
  };
});

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
});
afterEach(async () => {
  gate.held = null;
  await releaseStops();
  undo();
  await dropFixture(f);
});

it('a report still being rendered when its time is over: the command ends and says so, and the report is not written after', async () => {
  await REPORTS[0]!.start(f);
  let open!: () => void;
  gate.held = new Promise<void>((resolve) => (open = resolve));
  gate.waiting = 0;
  const wrote: ['out' | 'err', string][] = [];
  const io = { ...fakeIO(f.root, f.env), print: async (to: 'out' | 'err', s: string) => void wrote.push([to, s]) };
  const ended = await Promise.race([applyCommand({ rollback: true }, io, { reportMs: 50 }), pause(10_000, 'never ended')]);
  expect({ ended, record: existsSync(pendingRecordPath(f.env)) }).toEqual({ ended: 2, record: true });
  const notSaid = [['out', expect.stringContaining("izzy-ds couldn't write what it has to say (nothing read it within 0.05 s)")]];
  expect(gate.waiting).toBe(1); // the line that says so waits for nothing the report waits for
  expect(wrote).toEqual(notSaid);
  open();
  await pause(200);
  expect(wrote).toEqual(notSaid);
});
