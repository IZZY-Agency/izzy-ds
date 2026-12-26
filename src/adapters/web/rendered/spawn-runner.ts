// Starting a tool's runner for the rendered stage (Plan 4 Tasks 12 and 13): Playwright's test runner and Storybook's Vitest
// run. Shared so that both are tracked the same way.
import { spawn } from 'node:child_process';
import { terminateGroup, track } from '../../../core/process-guard.js';

export interface Spawned {
  code: number | null; // its own; null when a signal ended it, when it could not start, and when this runner ended it
  stdout: string;
  stderr: string; // with the child's own errors after it: why it could not start, a kill that was refused
  timedOut: boolean; // the limit was the first reason to stop it
  outputHeld: boolean; // something still held the output when the wait for it ran out: a process the child started may run on
  error: string | null; // the child's error while it ran, when that was the first reason to stop it
  notStopped: string | null; // why the stop did not end the child, when it had not exited at the end of it: it may run on
}

// the ANSI colour codes in a tool's messages
export const ANSI = /\u001b\[[0-9;]*m/g;
const STD_KEEP = 8000;

/** The last `n` non-empty lines of a tool's output, without colour codes. */
export const tail = (s: string, n: number): string => s.replace(ANSI, '').split('\n').filter((l) => l.trim() !== '').slice(-n).join('\n');

/** What became of a run that an error of its child ended (`error`), in the words that follow the run's name. */
export const afterError = (ran: Spawned): string => (ran.notStopped === null ? `was stopped after an error: ${tail(ran.stderr, 8)}`
  : `had an error (${ran.error}) and could not be stopped: ${ran.notStopped}`);

/** The hint of a failed run that may have left a process: itself (`tool`), or one it started (`one`: where to look); else ''. */
export function leftRunning(ran: Spawned, tool: string, one: string): string {
  if (ran.notStopped !== null) return `it may still be running: look for its ${tool} process, and end it`;
  if (!ran.outputHeld) return '';
  const ended = ran.timedOut || ran.error !== null ? 'was stopped' : 'had ended';
  return `a process it started may still be running (the run's output was still open after the run ${ended}): look for ${one}, and end it`;
}

// How long the pipes may stay open once the child has exited, or its stop has ended.
export const SETTLE_MARGIN_MS = 1000;

/**
 * Runs `cmd` (an argv array, no shell) in its own process group and resolves when it closes, with the last 8000 characters
 * of each output. Once the leader exits, whatever it left in its group is killed, and izzy-ds being stopped ends it first,
 * SIGTERM before SIGKILL so Playwright closes the browsers it leads (src/core/process-guard.ts, `graceMs`).
 *
 * A child still running after `limitMs` is stopped the same way and the result is `timedOut`; one that has an error while it
 * runs is too, and the result has the `error`: the first of the two reasons decides. A helper out of the guard's
 * reach (in a group of its own) can hold the pipes after the child has gone, so 'close' may never come: SETTLE_MARGIN_MS
 * after the child's exit, or after its stop when it did not exit, the result settles with the output there is, the child's
 * own exit code and `outputHeld`.
 */
export function spawnRunner(cmd: string[], cwd: string, env: Record<string, string>, graceMs: number, limitMs?: number): Promise<Spawned> {
  return new Promise((resolve) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    track(child, graceMs);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let error: string | null = null;
    let refused: string | null = null; // the first error of the stop itself
    let ending = false;
    let exited = false;
    let draining = false;
    let outputHeld = false;
    let exitCode: number | null = null;
    let timer: NodeJS.Timeout | undefined; // the limit's, then the margin's
    const errors = new Set<string>();
    const onStdout = (d: string) => {
      stdout = (stdout + d).slice(-STD_KEEP);
    };
    const onStderr = (d: string) => {
      stderr = (stderr + d).slice(-STD_KEEP);
    };
    // the one way out: nothing of this run stays on the child, and neither its pipes nor itself keep izzy-ds up
    const finish = () => {
      draining = true;
      clearTimeout(timer);
      child.stdout!.off('data', onStdout).destroy();
      child.stderr!.off('data', onStderr).destroy();
      child.off('error', onError).off('exit', onExit).off('close', finish);
      child.unref();
      const notStopped = ending && !exited ? refused ?? 'it did not end' : null;
      resolve({ code: ending ? null : exitCode, stdout, stderr: [stderr, ...errors].join('\n'), timedOut, outputHeld, error, notStopped });
    };
    // nothing more is to come but what is left in the pipes, which close at once unless something else holds them
    const drain = () => {
      if (draining) return;
      draining = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        outputHeld = true;
        finish();
      }, SETTLE_MARGIN_MS);
    };
    // `why`: the child's error, or null for the limit; a later reason changes nothing
    const end = async (why: string | null) => {
      if (ending || draining) return;
      ending = true;
      clearTimeout(timer);
      if (why === null) timedOut = true;
      else error = why;
      await terminateGroup(child, graceMs);
      drain();
    };
    const onExit = (code: number | null) => {
      exited = true;
      exitCode = code;
      drain();
    };
    // a child that never started has nothing to end; one that runs (a kill that was refused) goes through the same end
    const onError = (err: Error) => {
      errors.add(err.message);
      if (child.pid === undefined) finish();
      else if (ending) refused ??= err.message;
      else void end(err.message);
    };
    child.stdout!.setEncoding('utf8').on('data', onStdout);
    child.stderr!.setEncoding('utf8').on('data', onStderr);
    child.on('error', onError).once('exit', onExit).once('close', finish);
    if (limitMs !== undefined) {
      timer = setTimeout(() => void end(null), limitMs);
    }
  });
}
