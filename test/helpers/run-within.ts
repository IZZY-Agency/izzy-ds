import { runProcess, type ProcessResult } from '../../src/adapters/android/exec.js';

const TAIL = 4000; // characters of each stream an error shows

/**
 * Runs a long process (Gradle, the CLI over it) for an integration test, stopped with its whole tree after `timeoutMs`: a
 * test runner's own limit can't end a `spawnSync`, which blocks the worker the limit would run in. Rejects with what the
 * process printed when it hangs, can't start or ends with a code that is not in `codes` (0 unless given). Give it less time
 * than the test or hook around it has, so that this message is the one shown.
 */
export async function runWithin(cmd: string, args: string[], opts: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv; codes?: number[] }): Promise<ProcessResult> {
  const r = await runProcess(cmd, args, { cwd: opts.cwd, timeoutMs: opts.timeoutMs, env: opts.env });
  if (!r.timedOut && r.code !== null && (opts.codes ?? [0]).includes(r.code)) return r;
  const how = r.timedOut ? `did not end within ${opts.timeoutMs / 1000} s and was stopped` : r.code === null ? 'could not run' : `exited with ${r.code}`;
  throw new Error(`${[cmd, ...args].join(' ')} ${how}\nstdout: ${r.stdout.slice(-TAIL)}\nstderr: ${r.stderr.slice(-TAIL)}`);
}
