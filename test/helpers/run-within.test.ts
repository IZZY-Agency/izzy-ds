// test inputs: small node processes stand for a Gradle run
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ProcessResult } from '../../src/adapters/android/exec.js';
import { runWithin } from './run-within.js';
import { tempDir } from './temp.js';
import { limit } from './limits.js';

const node = (code: string, over: { timeoutMs?: number; codes?: number[]; afterTimeout?: () => Promise<string>; onFailure?: (r: ProcessResult) => Promise<string> } = {}) =>
  runWithin(process.execPath, ['-e', code], { cwd: import.meta.dirname, timeoutMs: 20_000, ...over });

describe('runWithin', () => {
  it('stops a process that hangs at its limit, and says so with what it had printed', async () => {
    const started = Date.now();
    const run = node("console.log('pid ' + process.pid); console.error('waiting'); setTimeout(() => {}, 8000)", { timeoutMs: 1500 });
    const error = await run.then(() => null, (e: Error) => e);
    expect(Date.now() - started).toBeLessThan(6000);
    expect(error?.message).toMatch(/did not end within 1\.5 s/);
    expect(error?.message).toContain('waiting');
    const pid = Number(/pid (\d+)/.exec(error!.message)![1]);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/), 5000); // the kill has a grace period
  }, limit(15_000));

  it('ends a process that ignores the first signal too, and its message promises no more than that', async () => {
    const seen = path.join(tempDir('izzy-ds-run-within-'), 'sigterm');
    const error = await node(
      `process.on('SIGTERM', () => require('node:fs').writeFileSync(${JSON.stringify(seen)}, 'ignored')); console.log('pid ' + process.pid); setInterval(() => {}, 1000)`,
      { timeoutMs: 1500 },
    ).then(() => null, (e: Error) => e);
    expect(error?.message).toContain('did not end within 1.5 s: its process group is being ended (SIGTERM, then SIGKILL)');
    expect(error?.message).toContain("Gradle's single-use daemon, can outlive it");
    const pid = Number(/pid (\d+)/.exec(error!.message)![1]);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/), 5000);
    expect(readFileSync(seen, 'utf8')).toBe('ignored');
  }, limit(15_000));

  it('after a timeout, and only then, it does what the caller asks and says how that went', async () => {
    const calls: string[] = [];
    const afterTimeout = (says: () => string) => () => { calls.push('called'); return Promise.resolve().then(says); };
    const hang = 'setTimeout(() => {}, 8000)';
    await expect(node(hang, { timeoutMs: 300, afterTimeout: afterTimeout(() => 'on emulator-5554 no process is left') }))
      .rejects.toThrow(/did not end within 0\.3 s[^\n]*\nafter the timeout: on emulator-5554 no process is left\n/);
    await expect(node(hang, { timeoutMs: 300, afterTimeout: afterTimeout(() => { throw new Error('no adb'); }) }))
      .rejects.toThrow(/did not end within 0\.3 s[^\n]*\nafter the timeout: failed, no adb\n/);
    expect(calls).toHaveLength(2);
    await expect(node('process.exit(3)', { afterTimeout: afterTimeout(() => 'x') })).rejects.toThrow(/exited with 3/);
    await node('0', { afterTimeout: afterTimeout(() => 'x') });
    expect(calls).toHaveLength(2);
  }, limit(15_000));

  it('whenever it fails, and only then, it adds what the caller reads of the output, and never loses its own message', async () => {
    const onFailure = (r: ProcessResult) => Promise.resolve(`read ${r.stdout.length} characters, code ${r.code}`);
    // all of the output, not the end the message shows
    await expect(node("process.stdout.write('x'.repeat(9000), () => process.exit(3))", { onFailure })).rejects.toThrow(/exited with 3\nread 9000 characters, code 3\nstdout: x/);
    await expect(node('setTimeout(() => {}, 8000)', { timeoutMs: 300, onFailure })).rejects.toThrow(/did not end within 0\.3 s[^\n]*\nread 0 characters, code null\nstdout: /);
    await expect(node('process.exit(3)', { onFailure: () => Promise.reject(new Error('no report')) })).rejects.toThrow(/exited with 3\nwhat failed could not be read: no report\nstdout: /);
    await expect(node('0', { onFailure: () => Promise.reject(new Error('called')) })).resolves.toMatchObject({ code: 0 });
  }, limit(15_000));

  it('a failed process is an error with its output, unless its exit code is one the caller expects', async () => {
    await expect(node("console.log('built'); console.error('why'); process.exit(3)")).rejects.toThrow(/exited with 3[\s\S]*built[\s\S]*why/);
    expect(await node("console.log('built'); process.exit(3)", { codes: [0, 3] })).toMatchObject({ code: 3, stdout: 'built\n' });
  });

  it('a process that succeeds gives its output', async () => {
    expect(await node("console.log('built')")).toMatchObject({ code: 0, stdout: 'built\n' });
  });
});
