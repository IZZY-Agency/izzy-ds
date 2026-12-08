// The stop-signal guard's clean-ups (src/core/process-guard.ts, onInterrupt; issue #100): what runs when izzy-ds is
// interrupted, after the tracked trees are ended and before the signal is re-raised. The children are test inputs written
// in process-guard-cleanup-child.mjs. On POSIX each test sends the child a real SIGINT. Windows can't deliver a signal to
// a node process (child.kill ends it at once), so there the child emits the signal on itself when told to on stdin, and
// the guard's re-raise, process.kill(process.pid, 'SIGINT'), ends it with an exit code instead of a signal.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLEANUP_MS } from '../../src/core/process-guard.js';
import { tempDir } from '../helpers/temp.js';

const WIN = process.platform === 'win32';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

interface Run {
  child: ChildProcessWithoutNullStreams;
  dir: string;
  ready: Promise<Record<string, unknown>>;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null } | null>;
  log: () => string[];
  stderr: () => string;
}

function start(mode: string, nodeArgs: string[] = []): Run {
  const dir = tempDir('izzy-ds-guard-cleanup-');
  const child = spawn(process.execPath, [...nodeArgs, path.join(import.meta.dirname, 'process-guard-cleanup-child.mjs'), dir, mode], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
  const ready = new Promise<Record<string, unknown>>((resolve, reject) => {
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
      if (out.includes('\n')) resolve(JSON.parse(out.slice(0, out.indexOf('\n'))) as Record<string, unknown>);
    });
    void exit.then(() => reject(new Error(`the child exited before it was ready: ${stderr}`)));
  });
  const file = path.join(dir, 'log');
  return {
    child, dir, ready,
    exited: Promise.race([exit, sleep(20_000).then(() => null)]),
    log: () => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l !== '') : []),
    stderr: () => stderr,
  };
}

const interrupt = (run: Run) => (WIN ? run.child.stdin.write('SIGINT\n') : run.child.kill('SIGINT'));
/** Ended by the re-raised SIGINT: the signal on POSIX; on Windows, process.kill of itself ends it with exit code 1. */
const endedBySigint = (end: { code: number | null; signal: NodeJS.Signals | null }) => (WIN ? end.code !== 0 : end.signal === 'SIGINT');

describe('the stop-signal guard\'s clean-ups (issue #100)', () => {
  it.skipIf(WIN)('a clean-up runs once, after the tracked trees are ended, also when further signals arrive close together', async () => {
    const run = start('order');
    let grand = 0;
    try {
      grand = (await run.ready).grand as number;
      await sleep(300); // the grandchild's handler is installed
      run.child.kill('SIGINT');
      await sleep(5); // the second arrives while the first waits for the grandchild to be reaped
      run.child.kill('SIGINT');
      await sleep(100); // the third while the clean-up runs
      run.child.kill('SIGINT');
      const end = await run.exited;
      expect(end, run.stderr()).not.toBeNull();
      expect(end!.signal).toBe('SIGINT');
      expect(run.log()).toEqual(['grand:false', 'A']);
      expect(alive(grand)).toBe(false);
    } finally {
      run.child.kill('SIGKILL');
      if (grand > 0 && alive(grand)) process.kill(-grand, 'SIGKILL');
    }
  }, 60_000);

  it(`one that throws, rejects or never settles keeps neither the others nor the re-raise from running (bound ${CLEANUP_MS} ms)`, async () => {
    const run = start('faulty');
    try {
      await run.ready;
      const t0 = Date.now();
      interrupt(run);
      const end = await run.exited;
      expect(end, run.stderr()).not.toBeNull();
      expect(endedBySigint(end!), JSON.stringify(end)).toBe(true);
      expect(run.log()).toEqual(['C']);
      expect(Date.now() - t0).toBeLessThan(CLEANUP_MS + 3000);
    } finally {
      run.child.kill('SIGKILL');
    }
  }, 60_000);

  it('an unregistered clean-up does not run', async () => {
    const run = start('unregister');
    try {
      await run.ready;
      interrupt(run);
      const end = await run.exited;
      expect(end, run.stderr()).not.toBeNull();
      expect(endedBySigint(end!), JSON.stringify(end)).toBe(true);
      expect(run.log()).toEqual(['Y']);
    } finally {
      run.child.kill('SIGKILL');
    }
  }, 60_000);

  it('nothing is retained once unregistered: the clean-up is collected and the guard stops listening', async () => {
    const run = start('leak', ['--expose-gc']);
    try {
      expect(await run.ready).toEqual({ retained: false, listeners: 0 });
    } finally {
      run.child.kill('SIGKILL');
    }
  }, 60_000);
});
