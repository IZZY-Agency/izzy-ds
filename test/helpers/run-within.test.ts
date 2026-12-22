// test inputs: small node processes stand for a Gradle run
import { describe, expect, it, vi } from 'vitest';
import { runWithin } from './run-within.js';

const node = (code: string, over: { timeoutMs?: number; codes?: number[] } = {}) =>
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
  }, 15_000);

  it('a failed process is an error with its output, unless its exit code is one the caller expects', async () => {
    await expect(node("console.log('built'); console.error('why'); process.exit(3)")).rejects.toThrow(/exited with 3[\s\S]*built[\s\S]*why/);
    expect(await node("console.log('built'); process.exit(3)", { codes: [0, 3] })).toMatchObject({ code: 3, stdout: 'built\n' });
  });

  it('a process that succeeds gives its output', async () => {
    expect(await node("console.log('built')")).toMatchObject({ code: 0, stdout: 'built\n' });
  });
});
