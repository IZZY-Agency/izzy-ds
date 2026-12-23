// The child processes of the shared test helpers, each with a limit of its own whose failure names the step and shows what
// the child had printed, so a stall says what stood still (issue #137). The failure is also written to the log: a test
// that is past its own limit by then is reported by vitest with its timeout alone.
import { execFileSync, spawn, type ExecFileSyncOptions, type SpawnOptions } from 'node:child_process';
import { CHILD_MS } from './limits.js';

interface Limit {
  limitMs?: number; // 0: none
}

function stalled(step: string, file: string, args: readonly string[], limitMs: number, out: string, err: string): Error {
  const message = `${step}: did not finish in ${limitMs / 1000} s and was killed\ncommand: ${[file, ...args].join(' ')}\nstdout:\n${out}\nstderr:\n${err}`;
  console.error(message);
  return new Error(message);
}

/** execFileSync, returning stdout; past `limitMs` the child is killed and the failure says which step it was. */
export function runChild(step: string, file: string, args: readonly string[], opts: ExecFileSyncOptions & Limit = {}): string {
  const { limitMs = CHILD_MS, ...options } = opts;
  try {
    return String(execFileSync(file, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options, encoding: 'utf8', timeout: limitMs, killSignal: 'SIGKILL' }));
  } catch (e) {
    const x = e as NodeJS.ErrnoException & { stdout?: unknown; stderr?: unknown };
    if (x.code !== 'ETIMEDOUT') throw e;
    throw stalled(step, file, args, limitMs, String(x.stdout ?? ''), String(x.stderr ?? ''));
  }
}

/** A child's exit code and both streams; past `limitMs` it is killed and the promise rejects, saying which step it was. */
export function spawnChild(step: string, file: string, args: readonly string[], opts: SpawnOptions & Limit = {}): Promise<{ code: number | null; out: string; err: string }> {
  const { limitMs = CHILD_MS, ...options } = opts;
  return new Promise((resolve, reject) => {
    const p = spawn(file, args, options);
    let out = '';
    let err = '';
    p.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')));
    p.stderr?.on('data', (d: Buffer) => (err += d.toString('utf8')));
    const timer =
      limitMs === 0
        ? undefined
        : setTimeout(() => {
            p.kill('SIGKILL');
            // a grandchild may still hold the pipes, and then `close` never comes
            p.stdout?.destroy();
            p.stderr?.destroy();
            reject(stalled(step, file, args, limitMs, out, err));
          }, limitMs);
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}
