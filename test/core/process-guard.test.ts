// The shared stop-signal guard (src/core/process-guard.ts; Plan 4 Task 12, round 2, row 3): what a child that
// tracks detached children does when it is stopped by a signal. The children are test inputs written in
// process-guard-child.mjs. POSIX only: they stop the child with a signal and watch process groups, which Windows has
// neither of; the Windows tree kill is process-guard-win32.test.ts (the Windows CI leg runs test/core).
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(process.platform === 'win32')('process-guard', () => {
  // issue #172, review 1, 6: a scratch folder lives no longer than the run, however a catchable signal ends it
  it.each([['SIGTERM', []], ['SIGINT', ['child']]] as const)('%s removes a scratch folder (%j), then ends the process', async (signal, extra) => {
    const dir = tempDir('izzy-ds-guard-');
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'process-guard-child.mjs'), dir, 'scratch', ...extra], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<NodeJS.Signals | null>((r) => child.once('exit', (_code, by) => r(by)));
    try {
      const { folder, quick } = await new Promise<{ folder: string; quick?: number }>((resolve, reject) => {
        child.stdout.setEncoding('utf8').on('data', (d: string) => resolve(JSON.parse(d) as { folder: string; quick?: number }));
        child.once('exit', () => reject(new Error(`the child exited before it was ready: ${stderr}`)));
      });
      expect(readdirSync(folder)).toEqual(['config.yml']);
      child.kill(signal);
      expect(await Promise.race([exited, sleep(15_000).then(() => 'still running')]), stderr).toBe(signal);
      expect(readdirSync(dir)).toEqual([]);
      if (quick !== undefined) expect(alive(quick)).toBe(false);
    } finally {
      child.kill('SIGKILL');
    }
  }, limit(30_000));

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
  }, limit(60_000));
  it('a child tracked while the stop signal waits is stopped too, before the signal is re-raised (round 3, finding 1)', async () => {
    const dir = tempDir('izzy-ds-guard-');
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'process-guard-child.mjs'), dir, 'late'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
    const pids: Record<string, number> = {};
    const lines: Array<(o: Record<string, number>) => void> = [];
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
      let nl;
      while ((nl = out.indexOf('\n')) >= 0) {
        const got = JSON.parse(out.slice(0, nl)) as Record<string, number>;
        out = out.slice(nl + 1);
        Object.assign(pids, got);
        lines.shift()?.(got);
      }
    });
    const next = () => new Promise<Record<string, number>>((r) => lines.push(r));
    try {
      await Promise.race([next(), exited.then(() => Promise.reject(new Error(`the guard's child exited before it was ready: ${stderr}`)))]);
      await sleep(300); // the grandchild's handler is installed
      child.kill('SIGINT'); // the stubborn child (grace 1500) holds the guard in its wait
      await sleep(200);
      const late = next();
      child.stdin.write('late\n');
      await late;
      const late0 = next();
      child.stdin.write('late0\n');
      await late0;
      expect(alive(pids.stubborn!)).toBe(true); // still inside the wait when both late children were tracked
      const end = await Promise.race([exited, sleep(15_000).then(() => null)]);
      expect(end, stderr).not.toBeNull();
      expect(end!.signal).toBe('SIGINT');
      for (let i = 0; i < 20 && Object.values(pids).some(alive); i++) await sleep(100);
      expect({ stubborn: alive(pids.stubborn!), late: alive(pids.late!), late0: alive(pids.late0!) }).toEqual({ stubborn: false, late: false, late0: false });
    } finally {
      child.kill('SIGKILL');
      for (const pid of Object.values(pids)) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  }, limit(60_000));
  it('reaps each child it killed before it re-raises the signal, so none is left a zombie where PID 1 reaps nothing (round 3, CI)', async () => {
    const dir = tempDir('izzy-ds-guard-');
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'process-guard-child.mjs'), dir, 'reap'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const lines: string[] = [];
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
      let nl;
      while ((nl = out.indexOf('\n')) >= 0) {
        lines.push(out.slice(0, nl));
        out = out.slice(nl + 1);
      }
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
    let pids: { stubborn: number; quick: number } | undefined;
    try {
      for (let i = 0; i < 100 && lines.length === 0; i++) await sleep(50);
      expect(lines, stderr).toHaveLength(1);
      pids = JSON.parse(lines[0]!) as { stubborn: number; quick: number };
      await sleep(300); // the grandchildren's handlers are installed
      child.kill('SIGINT');
      const end = await Promise.race([exited, sleep(15_000).then(() => null)]);
      expect(end, stderr).toEqual({ code: null, signal: 'SIGINT' });
      // at the re-raise, both were gone, not zombies of the child (state Z) that no one would reap once it died
      expect(JSON.parse(lines[1]!)).toEqual({ stubborn: '', quick: '' });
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
  }, limit(60_000));
});
