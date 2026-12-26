// Starting a tool's runner for the rendered stage (Plan 4 Tasks 12 and 13): Playwright's test runner and Storybook's Vitest
// run. Shared so that both are tracked the same way.
import { spawn } from 'node:child_process';
import { terminateGroup, track } from '../../../core/process-guard.js';

export interface Spawned {
  code: number | null; // null when a signal ended it, when it could not start, and on a timeout
  stdout: string;
  stderr: string; // with the child's own errors after it: why it could not start, a kill that was refused
  timedOut: boolean;
}

// the ANSI colour codes in a tool's messages
export const ANSI = /\u001b\[[0-9;]*m/g;
const STD_KEEP = 8000;

/** The last `n` non-empty lines of a tool's output, without colour codes. */
export const tail = (s: string, n: number): string => s.replace(ANSI, '').split('\n').filter((l) => l.trim() !== '').slice(-n).join('\n');

// How long the pipes may stay open once the stop of a child at its limit has ended.
export const SETTLE_MARGIN_MS = 1000;

/**
 * Runs `cmd` (an argv array, no shell) in its own process group and resolves when it closes, with the last 8000 characters
 * of each output. Once the leader exits, whatever it left in its group is killed, and izzy-ds being stopped ends it first,
 * SIGTERM before SIGKILL so Playwright closes the browsers it leads (src/core/process-guard.ts, `graceMs`).
 *
 * A child still running, or whose pipes are still open, after `limitMs` is stopped the same way and the result is `timedOut`.
 * A helper out of the guard's reach (in a group of its own) can hold the pipes after that, so 'close' may never come: the
 * result then settles SETTLE_MARGIN_MS after the stop has ended, `graceMs` at most, with the output it has.
 */
export function spawnRunner(cmd: string[], cwd: string, env: Record<string, string>, graceMs: number, limitMs?: number): Promise<Spawned> {
  return new Promise((resolve) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    track(child, graceMs);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let ending = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined; // the limit's, then the margin's
    const errors = new Set<string>();
    const onStdout = (d: string) => {
      stdout = (stdout + d).slice(-STD_KEEP);
    };
    const onStderr = (d: string) => {
      stderr = (stderr + d).slice(-STD_KEEP);
    };
    // the one way out: nothing of this run stays on the child, and neither its pipes nor itself keep izzy-ds up
    const finish = (code: number | null) => {
      settled = true;
      clearTimeout(timer);
      child.stdout!.off('data', onStdout).destroy();
      child.stderr!.off('data', onStderr).destroy();
      child.off('error', onError).off('close', finish);
      child.unref();
      resolve({ code: timedOut ? null : code, stdout, stderr: [stderr, ...errors].join('\n'), timedOut });
    };
    const end = async () => {
      if (ending) return;
      ending = true;
      clearTimeout(timer);
      await terminateGroup(child, graceMs);
      if (!settled) timer = setTimeout(() => finish(null), SETTLE_MARGIN_MS);
    };
    // a child that never started has nothing to end; one that runs (a kill that was refused) goes through the same end
    const onError = (err: Error) => {
      errors.add(err.message);
      if (child.pid === undefined) finish(null);
      else void end();
    };
    child.stdout!.setEncoding('utf8').on('data', onStdout);
    child.stderr!.setEncoding('utf8').on('data', onStderr);
    child.on('error', onError).once('close', finish);
    if (limitMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        void end();
      }, limitMs);
    }
  });
}
