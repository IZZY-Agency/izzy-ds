// The process runner the iOS adapter spawns every tool through (Plan 5 Task 1): an argument array, never a shell; the
// environment given, nothing merged in; bounded in time and in output. The child leads its own process group and is
// tracked by the web adapter's process guard (src/adapters/web/process-guard.ts), so a timeout, an output overflow or
// izzy-ds being stopped ends the child and everything it started.
import { spawn } from 'node:child_process';
import { terminateGroup, track } from '../web/process-guard.js';

export interface ExecResult {
  code: number | null; // null when the child was ended by a signal or never started
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  overflowed: boolean; // stdout or stderr passed maxOutputBytes: the child was stopped
}
export interface ExecOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  input?: string; // written to the child's stdin, which is then closed (closed at once when absent)
  maxOutputBytes?: number; // per stream; default MAX_OUTPUT_BYTES
}
export type Exec = (file: string, args: string[], opts: ExecOptions) => Promise<ExecResult>;

export const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
// A timed-out or overflowing child gets SIGTERM, then SIGKILL once this passes (xcodebuild writes its result bundle).
export const KILL_GRACE_MS = 5_000;

const SETTLE_MARGIN_MS = 1_000;

// The child's environment: a copy (Node writes into the object it is given), and exactly the caller's variables. Node
// adds the parent's NODE_V8_COVERAGE to a child env that lacks it (verified on Node 22.23.4); an own key set to
// undefined is skipped when Node builds the child's environment, so it stays out unless the caller set it.
function childEnv(env: Record<string, string>): Record<string, string | undefined> {
  const copy: Record<string, string | undefined> = { ...env };
  if (!Object.hasOwn(env, 'NODE_V8_COVERAGE')) copy.NODE_V8_COVERAGE = undefined;
  return copy;
}

export const execFileExec: Exec = (file, args, opts) =>
  new Promise((resolve) => {
    const cap = opts.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    const child = spawn(file, args, { cwd: opts.cwd, env: childEnv(opts.env), shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    track(child, KILL_GRACE_MS);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let sizes = [0, 0];
    let timedOut = false;
    let overflowed = false;
    let stopping = false;
    let exited: Pick<ExecResult, 'code' | 'signal'> | null = null;
    let giveUp: NodeJS.Timeout | undefined;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      void terminateGroup(child, KILL_GRACE_MS);
      // A helper in another process group can hold the pipes open after the group is gone, so 'close' may never come:
      // once the grace period has passed, the run settles with what it collected.
      giveUp = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(exited ?? { code: null, signal: null });
      }, KILL_GRACE_MS + SETTLE_MARGIN_MS);
    };
    const collect = (into: Buffer[], i: 0 | 1) => (d: Buffer) => {
      if (overflowed) return;
      if (sizes[i]! + d.length > cap) {
        overflowed = true;
        into.push(d.subarray(0, cap - sizes[i]!));
        stop();
        return;
      }
      sizes = i === 0 ? [sizes[0]! + d.length, sizes[1]!] : [sizes[0]!, sizes[1]! + d.length];
      into.push(d);
    };
    child.stdout.on('data', collect(out, 0));
    child.stderr.on('data', collect(err, 1));
    child.stdin.on('error', () => {}); // a child that exits without reading its input
    child.stdin.end(opts.input ?? '');
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, opts.timeoutMs);
    let settled = false;
    const finish = (r: Pick<ExecResult, 'code' | 'signal'>, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(giveUp);
      const stderr = Buffer.concat(err).toString('utf8') + extra;
      resolve({ ...r, stdout: Buffer.concat(out).toString('utf8'), stderr, timedOut, overflowed });
    };
    child.once('error', (e) => finish({ code: null, signal: null }, `${e.message}\n`));
    child.once('exit', (code, signal) => { exited = { code, signal }; });
    child.once('close', (code, signal) => finish({ code, signal }));
  });
