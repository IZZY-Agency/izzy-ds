import { spawn, type ChildProcess } from 'node:child_process';
import { terminateGroup, track } from '../web/process-guard.js';

export interface ProcessResult {
  code: number | null; // null on a timeout, whatever the process reported after it, and when it could not start
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
export type Runner = (
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv },
) => Promise<ProcessResult>;

const MAX_OUTPUT = 16 * 1024 * 1024; // bytes kept per stream; the rest is dropped, so a runaway tool can't exhaust memory
const GRACE_MS = 1000;

// Spawns without a shell (the arguments are never parsed by one). The child leads its own process group and is tracked
// by the process guard (src/adapters/web/process-guard.ts), so its whole tree ends with it, on a timeout, and when
// izzy-ds is stopped: a process group on POSIX, `taskkill /T /F` on Windows (Gradle and detekt fork JVMs). The deadline
// settles the result by itself, whether or not the pipes close (a descendant may hold them open), and a timeout outranks
// any exit code. A spawn failure (missing binary) resolves with code null and the error text in stderr.
export const runProcess: Runner = (cmd, args, opts) =>
  new Promise((resolve) => {
    const posix = process.platform !== 'win32';
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, shell: false, detached: posix, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: (err as Error).message, timedOut: false });
      return;
    }
    track(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const collect = (kind: 'out' | 'err') => (chunk: Buffer) => {
      if (kind === 'out') stdout = stdout.length < MAX_OUTPUT ? stdout + chunk.toString('utf8') : stdout;
      else stderr = stderr.length < MAX_OUTPUT ? stderr + chunk.toString('utf8') : stderr;
    };
    child.stdout!.on('data', collect('out'));
    child.stderr!.on('data', collect('err'));
    const done = (code: number | null, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: timedOut ? null : code, stdout, stderr: stderr + extra, timedOut });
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
