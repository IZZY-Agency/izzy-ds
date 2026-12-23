// The tests' own limits (test/helpers/limits.ts, child.ts, steps.ts), so that a test that stalls says which step stood
// still (issue #137). The children here are real `node` processes; the ones that hang are test inputs.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runChild, spawnChild } from '../helpers/child.js';
import { CHILD_MS, limit, STALL_MS } from '../helpers/limits.js';
import { gone } from '../helpers/processes.js';
import { stepReport } from '../helpers/steps.js';
import { tempDir } from '../helpers/temp.js';

const node = process.execPath;
// writes its pid to argv[1], prints on both streams, then waits for ever
const HANG = 'require("fs").writeFileSync(process.argv[1], String(process.pid)); process.stdout.write("half done\\n"); process.stderr.write("waiting on a lock\\n"); setInterval(() => {}, 1000);';
const pidFile = () => path.join(tempDir('izzy-ds-limits-'), 'pid');

describe('the Windows allowance', () => {
  it('is added to a limit on Windows alone', () => {
    const stall = process.platform === 'win32' ? 60_000 : 0;
    expect(STALL_MS).toBe(stall);
    expect(limit(30_000)).toBe(30_000 + stall);
    expect(CHILD_MS).toBe(stall);
  });
});

describe('runChild: a child past its limit', () => {
  it('is killed, and the failure names the step and shows what it had printed, in the error and in the log', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = pidFile();
    let message = '';
    try {
      runChild('the printed init', node, ['-e', HANG, file], { limitMs: 5_000 });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('the printed init: did not finish in 5 s and was killed');
    expect(message).toContain('stdout:\nhalf done');
    expect(message).toContain('stderr:\nwaiting on a lock');
    // the log has it too: past the test's own limit vitest reports its timeout in place of this error
    expect(logged).toHaveBeenCalledWith(message);
    logged.mockRestore();
    expect(gone(Number(readFileSync(file, 'utf8')))).toBe(true);
  }, limit(30_000));

  it('returns the stdout of one that ends in time, and keeps its own failure otherwise', () => {
    expect(runChild('echo', node, ['-e', 'process.stdout.write("ok")'], { limitMs: 30_000 })).toBe('ok');
    expect(() => runChild('exit 3', node, ['-e', 'process.exit(3)'], { limitMs: 30_000 })).toThrow(/Command failed/);
  }, limit(30_000));
});

describe('spawnChild: a child past its limit', () => {
  it('rejects with the step and what it had printed, and the child is gone', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const file = pidFile();
    await expect(spawnChild('the followed way out', node, ['-e', HANG, file], { limitMs: 5_000 })).rejects.toThrow(
      /the followed way out: did not finish in 5 s and was killed\n[\s\S]*stdout:\nhalf done[\s\S]*stderr:\nwaiting on a lock/,
    );
    logged.mockRestore();
    expect(existsSync(file)).toBe(true);
    await vi.waitFor(() => expect(gone(Number(readFileSync(file, 'utf8')))).toBe(true), { timeout: limit(5_000) });
  }, limit(30_000));

  it('resolves with the exit code and both streams of one that ends in time', async () => {
    const r = await spawnChild('echo', node, ['-e', 'process.stdout.write("o"); process.stderr.write("e"); process.exit(2)'], { limitMs: 30_000 });
    expect(r).toEqual({ code: 2, out: 'o', err: 'e' });
  }, limit(30_000));
});

describe('stepReport', () => {
  it('says which step stood still and how long each one before it took', () => {
    expect(
      stepReport(
        [
          ['copy the example', 0],
          ['git commit', 1_500],
          ['doctor', 2_000],
        ],
        33_000,
      ),
    ).toBe('the test failed in the step "doctor", 31.0 s after it started; before it: copy the example 1.5 s, git commit 0.5 s');
  });

  it('says so when no step had started', () => {
    expect(stepReport([], 10)).toBe('the test failed before its first step');
  });
});
