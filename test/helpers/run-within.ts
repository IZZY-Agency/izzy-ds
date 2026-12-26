import { runProcess, type ProcessResult } from '../../src/adapters/android/exec.js';

const TAIL = 4000; // characters of each stream an error shows

interface Within {
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  codes?: number[];
  afterTimeout?: () => Promise<string>;
  onFailure?: (r: ProcessResult) => Promise<string>;
}

/**
 * Runs a long process (Gradle, the CLI over it) for an integration test, with a deadline: a test runner's own limit can't
 * end a `spawnSync`, which blocks the worker the limit would run in. Rejects with what the process printed when it is not
 * done by then, can't start or ends with a code that is not in `codes` (0 unless given). Give it less time than the test or
 * hook around it has, so that this message is the one shown.
 *
 * At the deadline the process group it leads on this machine is ended: SIGTERM, then SIGKILL when it is still there a
 * second later. That is all that is promised. Gradle's single-use daemon can lead a group of its own and outlive it while it
 * shuts down, and what the process started on a device goes on there: `afterTimeout` is for that, and the sentence it gives
 * is in the message. `onFailure` is given all of the output of a process that fails, of which the message shows the end
 * alone, and what it gives, as what the process's own report says, comes before that end.
 */
export async function runWithin(cmd: string, args: string[], { cwd, timeoutMs, env, codes = [0], afterTimeout, onFailure }: Within): Promise<ProcessResult> {
  const r = await runProcess(cmd, args, { cwd, timeoutMs, env });
  if (!r.timedOut && r.code !== null && codes.includes(r.code)) return r;
  const how = r.timedOut
    ? `did not end within ${timeoutMs / 1000} s: its process group is being ended (SIGTERM, then SIGKILL); a process outside it, as Gradle's single-use daemon, can outlive it for a while`
    : r.code === null ? 'could not run' : `exited with ${r.code}`;
  const after = r.timedOut && afterTimeout !== undefined
    ? `\nafter the timeout: ${await afterTimeout().catch((e: unknown) => `failed, ${(e as Error).message}`)}`
    : '';
  const read = onFailure !== undefined ? `\n${await onFailure(r).catch((e: unknown) => `what failed could not be read: ${(e as Error).message}`)}` : '';
  throw new Error(`${[cmd, ...args].join(' ')} ${how}${after}${read}\nstdout: ${r.stdout.slice(-TAIL)}\nstderr: ${r.stderr.slice(-TAIL)}`);
}
