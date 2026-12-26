import { spawn, type ChildProcess } from 'node:child_process';
import { terminateGroup, track } from '../../core/process-guard.js';

export interface ProcessResult {
  code: number | null; // null on a timeout, whatever the process reported after it, and when it could not start
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cut: readonly ('stdout' | 'stderr')[]; // the streams that passed MAX_OUTPUT: their middle is missing, so they are not to be parsed
}
export type Runner = (
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv },
) => Promise<ProcessResult>;

export const MAX_OUTPUT = 16 * 1024 * 1024; // bytes kept per stream, so a runaway tool can't exhaust memory
export const KEPT = `the ${MAX_OUTPUT / (1024 * 1024)} MiB izzy-ds keeps`;
const GRACE_MS = 1000;

const isContinuation = (b: number | undefined) => b !== undefined && (b & 0xc0) === 0x80;

// Where `head` ends on a whole character: before its last UTF-8 sequence when that one is cut short.
function wholeEnd(head: Buffer): number {
  let lead = head.length - 1;
  while (lead > 0 && head.length - lead < 4 && isContinuation(head[lead])) lead--;
  const first = head[lead];
  if (first === undefined) return head.length;
  const size = first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;
  return head.length - lead < size ? lead : head.length;
}

/**
 * One stream's output, held as bytes and decoded once as UTF-8 (a character split across two chunks stays whole).
 * Over `max` bytes it keeps the first half and a rolling last part with the rest of the budget, both cut on character
 * boundaries, with a marker between that says how many bytes were left out: a tool's last lines, where it states why it
 * failed, are always there.
 */
export class OutputCapture {
  private readonly headMax: number;
  private readonly tailMax: number;
  private head: Buffer[] = [];
  private headBytes = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  private dropped = 0;

  constructor(max: number) {
    this.headMax = Math.floor(max / 2);
    this.tailMax = max - this.headMax;
  }

  push(chunk: Buffer): void {
    let rest = chunk;
    if (this.headBytes < this.headMax) {
      const take = rest.subarray(0, this.headMax - this.headBytes);
      this.head.push(take);
      this.headBytes += take.length;
      rest = rest.subarray(take.length);
    }
    if (rest.length === 0) return;
    this.tail.push(rest);
    this.tailBytes += rest.length;
    while (this.tailBytes > this.tailMax) {
      const first = this.tail[0]!;
      const over = this.tailBytes - this.tailMax;
      if (first.length <= over) {
        this.tail.shift();
        this.tailBytes -= first.length;
        this.dropped += first.length;
      } else {
        this.tail[0] = first.subarray(over);
        this.tailBytes -= over;
        this.dropped += over;
      }
    }
  }

  get cut(): boolean {
    return this.dropped > 0;
  }

  text(): string {
    const head = Buffer.concat(this.head);
    const tail = Buffer.concat(this.tail);
    if (this.dropped === 0) return Buffer.concat([head, tail]).toString('utf8');
    const end = wholeEnd(head);
    let start = 0; // past what is left of a character the cut split
    while (start < tail.length && isContinuation(tail[start])) start++;
    const dropped = this.dropped + (head.length - end) + start;
    return `${head.subarray(0, end).toString('utf8')}\n[izzy-ds: ${dropped} bytes of this output were dropped here]\n${tail.subarray(start).toString('utf8')}`;
  }
}

// Spawns without a shell (the arguments are never parsed by one). The child leads its own process group and is tracked
// by the process guard (src/core/process-guard.ts), so its whole tree ends with it, on a timeout, and when
// izzy-ds is stopped: a process group on POSIX, `taskkill /T /F` on Windows (Gradle and detekt fork JVMs). The deadline
// settles the result by itself, whether or not the pipes close (a descendant may hold them open), and a timeout outranks
// any exit code. A tool that prints more than MAX_OUTPUT runs on (a noisy build can still succeed, and its report is a
// file), and `cut` names the streams that lack their middle. A spawn failure (missing binary) resolves with code null and
// the error text in stderr.
export const runProcess: Runner = (cmd, args, opts) =>
  new Promise((resolve) => {
    const posix = process.platform !== 'win32';
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, shell: false, detached: posix, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: (err as Error).message, timedOut: false, cut: [] });
      return;
    }
    track(child);
    const stdout = new OutputCapture(MAX_OUTPUT);
    const stderr = new OutputCapture(MAX_OUTPUT);
    let timedOut = false;
    let settled = false;
    child.stdout!.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr!.on('data', (chunk: Buffer) => stderr.push(chunk));
    const done = (code: number | null, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const cut = [...(stdout.cut ? ['stdout' as const] : []), ...(stderr.cut ? ['stderr' as const] : [])];
      resolve({ code: timedOut ? null : code, stdout: stdout.text(), stderr: stderr.text() + extra, timedOut, cut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      void terminateGroup(child, GRACE_MS);
      child.stdout!.destroy();
      child.stderr!.destroy();
      done(null);
    }, opts.timeoutMs);
    child.on('error', (err) => done(null, err.message));
    child.on('close', (code) => done(code));
  });
