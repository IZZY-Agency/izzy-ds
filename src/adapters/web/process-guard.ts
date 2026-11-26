// The stop-signal guard for the child processes izzy-ds starts in their own process group (Plan 4 Task 12, round 2,
// row 3; the pattern PR #13's SCSS/Less/Tailwind compile children introduced, now shared).
//
// Each tracked child leads its own process group (`detached`), which a terminal's Ctrl-C doesn't reach, and a child stuck
// in its work never sees its IPC channel or stdin close. So while any lives, izzy-ds exiting or being stopped by a signal
// ends their groups first, then lets the signal do what it would have done:
//   - a child tracked with no grace (the compile children) gets SIGKILL at once;
//   - a child tracked with a grace period (the rendered stage's Playwright runner, its server and its browser probe)
//     gets SIGTERM, so it can close what it leads (Playwright's SIGTERM handler closes its browsers, which lead their own
//     groups), and SIGKILL once its group is empty of live members or the grace period ends, whichever comes first.
// An exit of izzy-ds itself can't wait: it kills every tracked group at once.
import type { ChildProcess } from 'node:child_process';

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const POLL_MS = 50;

// The live children and each one's grace period (0: no SIGTERM first).
const live = new Map<ChildProcess, number>();
// The children whose group was swept once they had exited: izzy-ds no longer owns that id, which may be reused.
const released = new WeakSet<ChildProcess>();
let guarding = false;
let stopping = false;

/** Whether anything still runs in the child's process group (the kernel doesn't reuse a live group's id). */
function groupAlive(child: ChildProcess): boolean {
  if (child.pid === undefined || released.has(child)) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Signals a child's process group: the child and anything it started. A leader that has exited still names its group
 * while anything it started runs in it, so only a released group is left alone.
 */
export function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined || released.has(child)) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal); // no group left: at most the child itself
    } catch {
      // gone already
    }
  }
}

/**
 * Ends a child's process group the polite way: SIGTERM, then SIGKILL once the group has no live member or `graceMs` has
 * passed. Resolves when that is done (the child's own exit may follow a moment later).
 */
export async function terminateGroup(child: ChildProcess, graceMs: number): Promise<void> {
  if (child.pid === undefined) return;
  signalGroup(child, 'SIGTERM');
  const until = Date.now() + graceMs;
  while (groupAlive(child) && Date.now() < until) await new Promise<void>((r) => setTimeout(r, POLL_MS));
  if (groupAlive(child)) signalGroup(child, 'SIGKILL');
}

const killLive = () => {
  for (const child of live.keys()) signalGroup(child, 'SIGKILL');
};

function stopGuarding() {
  if (!guarding) return;
  guarding = false;
  process.off('exit', killLive);
  for (const signal of STOP_SIGNALS) process.off(signal, onStopSignal);
}

const finish = (signal: NodeJS.Signals) => {
  stopping = false;
  stopGuarding();
  process.kill(process.pid, signal); // with izzy-ds's listener gone: the default action, or another listener's
};

function onStopSignal(signal: NodeJS.Signals) {
  if (stopping) {
    // a second signal while the children are being asked to stop: no more waiting
    killLive();
    finish(signal);
    return;
  }
  const polite = [...live].filter(([child, grace]) => grace > 0 && !released.has(child));
  for (const [child, grace] of live) if (grace === 0) signalGroup(child, 'SIGKILL');
  if (polite.length === 0) return finish(signal);
  stopping = true;
  for (const [child] of polite) signalGroup(child, 'SIGTERM');
  const until = Date.now() + Math.max(...polite.map(([, grace]) => grace));
  const poll = () => {
    if (!stopping) return; // a second signal ended it
    if (polite.some(([child]) => groupAlive(child)) && Date.now() < until) {
      setTimeout(poll, POLL_MS);
      return;
    }
    for (const [child] of polite) if (groupAlive(child)) signalGroup(child, 'SIGKILL');
    finish(signal);
  };
  setTimeout(poll, POLL_MS);
}

/**
 * Tracks a child that leads its own process group (spawned `detached`). Whatever ends it (a crash, a kill, its own exit),
 * its group is swept at that moment, so a subprocess it started can't outlive it; then the group is released and the
 * child untracked. Register it right after spawning, before any other exit listener. `graceMs` is how long a stop signal
 * to izzy-ds waits for the child's group to end after SIGTERM (0: SIGKILL at once).
 */
export function track(child: ChildProcess, graceMs = 0): void {
  live.set(child, graceMs);
  if (!guarding) {
    guarding = true;
    process.on('exit', killLive);
    for (const signal of STOP_SIGNALS) process.on(signal, onStopSignal);
  }
  const untrack = () => {
    if (live.delete(child) && live.size === 0) stopGuarding();
  };
  child.once('exit', () => {
    signalGroup(child, 'SIGKILL');
    released.add(child);
    untrack();
  });
  child.on('error', () => {
    if (child.pid === undefined) untrack(); // it never started, so no exit follows
  });
}
