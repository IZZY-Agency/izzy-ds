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
// A child tracked while a stop signal waits joins that wait (SIGTERM, or SIGKILL at once with no grace), and every group
// still tracked when the wait ends gets SIGKILL before the signal is re-raised, so none outlives izzy-ds.
// izzy-ds re-raises the signal only once it has reaped each child it killed (up to 1 s), so none is left a zombie where
// PID 1 reaps nothing.
// An exit of izzy-ds itself can't wait: it kills every tracked group at once.
// A scratch folder outside the project (guardFolder) is removed at that same point, once the children that may write into
// it are ended: on an exit, and before a stop signal is re-raised.
// On Windows, which has no process groups or signals, ending a child's group is `taskkill /T /F` of its tree
// (treeKillCommand): the child and what it started, at once, for every tracked child (the build, the server, the scan).
import { spawnSync, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';

const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const POLL_MS = 50;

// The live children and each one's grace period (0: no SIGTERM first).
const live = new Map<ChildProcess, number>();
// The children whose group was swept once they had exited: izzy-ds no longer owns that id, which may be reused.
const released = new WeakSet<ChildProcess>();
// The scratch folders to remove if izzy-ds ends before their owner removes them.
const folders = new Set<string>();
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
  // Windows has no process groups or signals: the child's tree ends at once, whatever the signal (PR #47 review W02)
  if (process.platform === 'win32') {
    killTree(child);
    return;
  }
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
 * The command that ends process `pid` and every process it started, forced, on Windows: `taskkill /pid <pid> /T /F`,
 * by its absolute path in the system directory (`%SystemRoot%\\System32`, else `%windir%`), never looked up through
 * PATH. null when the system directory isn't an absolute Windows path: then nothing runs.
 */
export function treeKillCommand(pid: number, env: NodeJS.ProcessEnv = process.env): [string, string[]] | null {
  const system = env.SystemRoot || env.windir;
  if (system === undefined || !path.win32.isAbsolute(system) || !/^[A-Za-z]:\\/.test(system)) return null;
  return [path.win32.join(system, 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F']];
}

// Synchronous, so it also runs from an 'exit' listener; a tree already gone, or no taskkill, leaves at most the child to
// end, as child.kill does.
function killTree(child: ChildProcess): void {
  const cmd = child.pid === undefined ? null : treeKillCommand(child.pid);
  if (cmd !== null) {
    const done = spawnSync(cmd[0], cmd[1], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    if (done.error === undefined && done.status === 0) return;
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // gone already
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

const removeFolders = () => {
  for (const dir of folders) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // left for the system to clear: never what the run ends with
    }
  }
  folders.clear();
};
const onExit = () => {
  killLive();
  removeFolders();
};

function startGuarding() {
  if (guarding) return;
  guarding = true;
  process.on('exit', onExit);
  for (const signal of STOP_SIGNALS) process.on(signal, onStopSignal);
}

function stopGuarding() {
  if (!guarding) return;
  guarding = false;
  process.off('exit', onExit);
  for (const signal of STOP_SIGNALS) process.off(signal, onStopSignal);
}

// The wait a stop signal started: the children it asked to stop and when it gives up on them. A child tracked during
// the wait (izzy-ds's own code keeps running through it, so the rendered stage may start its ask child once the runner
// has exited) joins it at once.
let wait: { polite: ChildProcess[]; until: number } | null = null;

// Set while `finish` waits for its killed children to be reaped.
let reaping = false;
const REAP_MS = 1000;

const raise = (signal: NodeJS.Signals) => {
  reaping = false;
  removeFolders();
  stopGuarding();
  process.kill(process.pid, signal); // with izzy-ds's listener gone: the default action, or another listener's
};

// Every group still tracked, the late ones included, gets SIGKILL before the exit listener goes; then, when the signal's
// default action will end izzy-ds (no other listener), it is re-raised once each tracked child has been reaped (its `exit` event: Node has waited on it) or REAP_MS has passed.
// Re-raised at once, a child just killed is reaped by no one in a container whose PID 1 doesn't reap (the Playwright CI
// image under GitHub Actions runs `tail -f /dev/null` as PID 1): it stays a zombie for good (round 3, CI).
const finish = (signal: NodeJS.Signals) => {
  stopping = false;
  wait = null;
  killLive();
  // Another listener for the signal means the process lives on (and Node reaps the children as usual): that listener
  // gets the signal at once, as before, never after it may have gone.
  if (live.size === 0 || process.listeners(signal).some((l) => l !== onStopSignal)) return raise(signal);
  reaping = true;
  const until = Date.now() + REAP_MS;
  const poll = () => {
    if (!reaping) return; // a further signal raised it already
    if (live.size > 0 && Date.now() < until) {
      setTimeout(poll, 10);
      return;
    }
    raise(signal);
  };
  setTimeout(poll, 10);
};

/** A child tracked while a stop signal waits: SIGKILL at once with no grace, else SIGTERM and into the wait. */
function joinWait(child: ChildProcess, graceMs: number) {
  if (graceMs === 0 || wait === null) {
    signalGroup(child, 'SIGKILL');
    return;
  }
  signalGroup(child, 'SIGTERM');
  wait.polite.push(child);
  wait.until = Math.max(wait.until, Date.now() + graceMs);
}

function onStopSignal(signal: NodeJS.Signals) {
  if (reaping) return raise(signal); // a further signal while the killed children are reaped: no more waiting at all
  if (stopping) {
    // a second signal while the children are being asked to stop: no more waiting
    finish(signal);
    return;
  }
  const polite = [...live].filter(([child, grace]) => grace > 0 && !released.has(child));
  for (const [child, grace] of live) if (grace === 0) signalGroup(child, 'SIGKILL');
  if (polite.length === 0) return finish(signal);
  stopping = true;
  for (const [child] of polite) signalGroup(child, 'SIGTERM');
  const current = { polite: polite.map(([child]) => child), until: Date.now() + Math.max(...polite.map(([, grace]) => grace)) };
  wait = current;
  const poll = () => {
    if (wait !== current) return; // a second signal ended it
    if (current.polite.some(groupAlive) && Date.now() < current.until) {
      setTimeout(poll, POLL_MS);
      return;
    }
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
  if (stopping) joinWait(child, graceMs);
  else if (reaping) signalGroup(child, 'SIGKILL'); // tracked while the stop's last step waits for its reaping
  startGuarding();
  const untrack = () => {
    if (live.delete(child) && live.size === 0 && folders.size === 0) stopGuarding();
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

/** Removes the folder `dir` if izzy-ds exits or is stopped before the returned function is called (its owner removed it). */
export function guardFolder(dir: string): () => void {
  folders.add(dir);
  startGuarding();
  return () => {
    if (folders.delete(dir) && live.size === 0 && folders.size === 0) stopGuarding();
  };
}
