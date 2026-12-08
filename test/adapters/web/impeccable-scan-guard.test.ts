// Issue #33, item 2: an impeccable scan (the rendered stage's URL scan, and the source stage's file scan: one spawn)
// leads its own process group, which a terminal's Ctrl-C does not reach. Invariant: every detached child izzy-ds starts
// joins the stop-signal guard (src/core/process-guard.ts), so stopping izzy-ds ends the scan and whatever it started. The
// processes are test inputs written in impeccable-scan-child.mjs.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gone } from '../../helpers/processes.js';
import { tempDir } from '../../helpers/temp.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(process.platform === 'win32')('an impeccable scan when izzy-ds is stopped', () => {
  it('ends with izzy-ds: the engine and the process it started are gone', async () => {
    const dir = tempDir('izzy-ds-scan-guard-');
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'impeccable-scan-child.mjs'), dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<NodeJS.Signals | null>((r) => child.once('exit', (_c, signal) => r(signal)));
    const file = path.join(dir, 'pids.json');
    let pids: { engine: number; browser: number } | undefined;
    try {
      for (let i = 0; i < 100 && !existsSync(file); i++) await sleep(100);
      expect(existsSync(file), stderr).toBe(true);
      await sleep(100); // the file is written in one call; give it a moment to be complete
      pids = JSON.parse(readFileSync(file, 'utf8')) as { engine: number; browser: number };
      child.kill('SIGINT');
      expect(await Promise.race([exited, sleep(15_000).then(() => 'timeout')])).toBe('SIGINT');
      // gone(): the scan's own child loses its parent with the scan, and in a container whose PID 1 doesn't reap (a
      // GitHub container job) it stays a zombie, which signal 0 still finds although it runs nothing
      for (let i = 0; i < 30 && !(gone(pids.engine) && gone(pids.browser)); i++) await sleep(100);
      expect([gone(pids.engine), gone(pids.browser)]).toEqual([true, true]);
    } finally {
      child.kill('SIGKILL');
      if (pids !== undefined) {
        try {
          process.kill(-pids.engine, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  }, 60_000);
});
