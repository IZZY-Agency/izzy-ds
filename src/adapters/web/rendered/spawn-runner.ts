// Starting a tool's runner for the rendered stage (Plan 4 Tasks 12 and 13): Playwright's test runner and Storybook's Vitest
// run. Shared so that both are tracked the same way.
import { spawn } from 'node:child_process';
import { track } from '../../../core/process-guard.js';

export interface Spawned {
  code: number | null;
  stdout: string;
  stderr: string;
}

// the ANSI colour codes in a tool's messages
export const ANSI = /\u001b\[[0-9;]*m/g;
const STD_KEEP = 8000;

/** The last `n` non-empty lines of a tool's output, without colour codes. */
export const tail = (s: string, n: number): string => s.replace(ANSI, '').split('\n').filter((l) => l.trim() !== '').slice(-n).join('\n');

/**
 * Runs `cmd` (an argv array, no shell) in its own process group and resolves when it closes, with the last 8000 characters
 * of each output. Once the leader exits, whatever it left in its group is killed, and izzy-ds being stopped ends it first,
 * SIGTERM before SIGKILL so Playwright closes the browsers it leads (src/core/process-guard.ts, `graceMs`). `onSpawn` gets the child,
 * for a caller that ends it early (a timeout).
 */
export function spawnRunner(
  cmd: string[], cwd: string, env: Record<string, string>, graceMs: number, onSpawn?: (child: ReturnType<typeof spawn>) => void,
): Promise<Spawned> {
  return new Promise((resolve) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    track(child, graceMs);
    onSpawn?.(child);
    let stdout = '';
    let stderr = '';
    child.stdout!.setEncoding('utf8').on('data', (d: string) => {
      stdout = (stdout + d).slice(-STD_KEEP);
    });
    child.stderr!.setEncoding('utf8').on('data', (d: string) => {
      stderr = (stderr + d).slice(-STD_KEEP);
    });
    child.once('error', (err) => resolve({ code: null, stdout, stderr: `${stderr}\n${err.message}` }));
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}
