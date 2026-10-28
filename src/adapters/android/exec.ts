import { spawn } from 'node:child_process';

export interface ProcessResult {
  code: number | null;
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

// Spawns without a shell (the arguments are never parsed by one). On POSIX the child leads its own process group so a
// timeout can kill the whole tree (Gradle and detekt fork JVMs). A spawn failure (missing binary) resolves with
// code null and the error text in stderr instead of rejecting.
export const runProcess: Runner = (cmd, args, opts) =>
  new Promise((resolve) => {
    const posix = process.platform !== 'win32';
    let child;
    try {
      child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, shell: false, detached: posix, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: (err as Error).message, timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const collect = (kind: 'out' | 'err') => (chunk: Buffer) => {
      if (kind === 'out') stdout = stdout.length < MAX_OUTPUT ? stdout + chunk.toString('utf8') : stdout;
      else stderr = stderr.length < MAX_OUTPUT ? stderr + chunk.toString('utf8') : stderr;
    };
    child.stdout.on('data', collect('out'));
    child.stderr.on('data', collect('err'));
    const kill = () => {
      try {
        if (posix && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    const done = (code: number | null, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: stderr + extra, timedOut });
    };
    child.on('error', (err) => done(null, err.message));
    child.on('close', (code) => done(code));
  });
