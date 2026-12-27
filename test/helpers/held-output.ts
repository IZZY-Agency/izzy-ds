// Test-only: real processes that keep a runner's output open (held-output-child.mjs), and the runner's limit in the test's
// hand, so that a slow start of a process never uses up the time a test is about.
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import { CHILD_MS, limit } from './limits.js';
import { commandLine, gone } from './processes.js';
import { tempDir } from './temp.js';

export const HELD_OUTPUT_CHILD = path.join(import.meta.dirname, 'held-output-child.mjs');
/** The guard against a test that is stuck; a test that waits gives itself more (STUCK_TEST_MS). */
export const STUCK_MS = limit(20_000);
export const STUCK_TEST_MS = limit(60_000);

const now = performance.now.bind(performance); // the real clock, also while a test holds the one its subject reads
const until = async (ok: () => boolean, ms: number): Promise<boolean> => {
  for (const end = now() + ms; now() < end && !ok(); ) await new Promise((r) => setTimeout(r, 25));
  return ok();
};
/** How long a process has to end by itself once the lifeline has gone (it looks every 100 ms), before it is killed.
 * Two tests wait it out, so it has the Windows runner's allowance alone. */
const LIFELINE_MS = 2_000 + CHILD_MS;
export const allGone = (pids: number[]): Promise<boolean> => until(() => pids.every(gone), STUCK_MS);

export interface Holders {
  leader: number;
  helper: number;
}
export interface HeldOutput {
  folder: string;
  /** The command of a leader that starts a helper on its own output; it exits with `exits`, or stays when that is not given. */
  leader: (how: { ownGroup: boolean; exits?: number; deaf?: boolean; exitsWellOnTerm?: boolean }) => string[];
  /** The processes, once the helper has been started. */
  ready: () => Promise<Holders>;
}

/**
 * A folder for such processes. Their end is registered here, before any of them is started: without the lifeline each ends
 * by itself, known or not. `children` (startedChildren, read at the end) are this process's own: one that runs is killed
 * through its handle. The helper is known by its id only, which may be another process's once it has gone: it is killed
 * only when that id still runs a command line with this folder in it. Both are seen gone before the folder is removed.
 */
export function heldOutput(children: readonly ChildProcess[]): HeldOutput {
  const folder = tempDir('izzy-ds-held-');
  const lifeline = path.join(folder, 'lifeline');
  const file = path.join(folder, 'ready.json');
  let known: Holders | null = null;
  const look = () => {
    if (known === null && existsSync(file)) known = JSON.parse(readFileSync(file, 'utf8')) as Holders;
    return known !== null;
  };
  writeFileSync(lifeline, '');
  // vitest runs these last registered first: before tempDir's removal of the folder
  onTestFinished(async () => {
    expect(existsSync(folder), 'the folder was removed before its processes were ended').toBe(true);
    look();
    rmSync(lifeline, { force: true });
    const running = () => children.filter((c) => c.pid !== undefined && c.exitCode === null && c.signalCode === null);
    for (const child of running()) child.kill('SIGKILL');
    expect(await until(() => running().length === 0, STUCK_MS), 'a child of this test is still running').toBe(true);
    if (known === null || await until(() => gone(known!.helper), LIFELINE_MS)) return;
    const { helper } = known;
    if (!commandLine(helper).includes(folder)) return; // its id is another process's now
    try {
      process.kill(helper, 'SIGKILL');
    } catch {
      // gone
    }
    expect(await allGone([helper]), 'a helper of this test is still running').toBe(true);
  }, STUCK_TEST_MS);
  return {
    folder,
    leader: (how) => [process.execPath, HELD_OUTPUT_CHILD, 'leader', folder, JSON.stringify(how)],
    ready: async () => {
      expect(await until(look, STUCK_MS), 'the processes did not start').toBe(true);
      return known!;
    },
  };
}

/**
 * A limit that only the test ends: `ms` is a delay far longer than any test, by which the runner's one timer is found;
 * `reach` runs what that timer would run.
 */
export function limitInHand(ms = 3_600_011): { ms: number; reach: () => void } {
  const real = globalThis.setTimeout;
  let own: (() => void) | null = null;
  const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, delay?: number, ...args: unknown[]) => {
    if (delay === ms) own = run;
    return (real as (...a: unknown[]) => unknown)(run, delay, ...args);
  }) as typeof setTimeout);
  onTestFinished(() => spy.mockRestore());
  return {
    ms,
    reach: () => {
      if (own === null) throw new Error(`no timer of ${ms} ms was set`);
      own();
    },
  };
}

/**
 * The system refuses to signal `child` and its group (`only`: with that signal), until the test ends. As Node tells it: a
 * kill of the group throws, the child's own is an 'error' event of the child. POSIX only.
 */
export function refuseKills(child: ChildProcess, only?: NodeJS.Signals): void {
  const denied = Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
  const refused = (signal: unknown) => signal !== 0 && (only === undefined || signal === only);
  const kill = process.kill.bind(process);
  const own = child.kill.bind(child);
  const spies = [
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === -child.pid! && refused(signal)) throw denied;
      return kill(pid, signal);
    }),
    vi.spyOn(child, 'kill').mockImplementation((signal) => (refused(signal) ? !child.emit('error', denied) : own(signal))),
  ];
  onTestFinished(() => spies.forEach((s) => s.mockRestore()));
}

/** What `run` gives; a run that never settles is an error of its own words, not a test that times out. */
export async function settled<T>(run: Promise<T>): Promise<T> {
  let guard: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([run, new Promise<never>((_, no) => { guard = setTimeout(() => no(new Error('the runner is still pending')), STUCK_MS); })]);
  } finally {
    clearTimeout(guard);
  }
}
