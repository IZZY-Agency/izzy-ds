// The shared stop-signal guard (src/adapters/web/process-guard.ts; Plan 4 Task 12, round 2, row 3): what a child that
// tracks detached children does when it is stopped by a signal. The children are test inputs written in
// process-guard-child.mjs.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../helpers/temp.js';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('process-guard', () => {
  it('on a stop signal: SIGTERM first to a child with a grace period, SIGKILL after it, SIGKILL at once with none, then the signal re-raised', async () => {
    const dir = tempDir('izzy-ds-guard-');
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'process-guard-child.mjs'), dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
    let pids: { polite: number; stubborn: number; quick: number } | undefined;
    try {
      const ready = await new Promise<{ polite: number; stubborn: number; quick: number }>((resolve, reject) => {
        let out = '';
        child.stdout.setEncoding('utf8').on('data', (d: string) => {
          out += d;
          if (out.includes('\n')) resolve(JSON.parse(out) as { polite: number; stubborn: number; quick: number });
        });
        child.once('exit', () => reject(new Error(`the guard's child exited before it was ready: ${stderr}`)));
      });
      pids = ready;
      await sleep(300); // the grandchildren's handlers are installed
      expect([alive(pids.polite), alive(pids.stubborn), alive(pids.quick)]).toEqual([true, true, true]);
      const t0 = Date.now();
      child.kill('SIGINT');
      const end = await Promise.race([exited, sleep(15_000).then(() => null)]);
      expect(end, stderr).not.toBeNull();
      expect(end!.signal).toBe('SIGINT'); // re-raised once its children are gone
      expect(Date.now() - t0).toBeLessThan(8000);
      expect(existsSync(path.join(dir, 'polite.term'))).toBe(true); // asked first, and it closed itself
      expect(existsSync(path.join(dir, 'quick.term'))).toBe(false); // no grace: never asked
      for (let i = 0; i < 20 && (alive(pids.polite) || alive(pids.stubborn) || alive(pids.quick)); i++) await sleep(100);
      expect([alive(pids.polite), alive(pids.stubborn), alive(pids.quick)]).toEqual([false, false, false]);
    } finally {
      child.kill('SIGKILL');
      for (const pid of Object.values(pids ?? {})) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  }, 60_000);
});
