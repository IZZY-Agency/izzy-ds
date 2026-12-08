import { describe, expect, it } from 'vitest';
import { runProcess } from '../../../src/adapters/android/exec.js';

// Real processes (node itself): a parent that starts a grandchild holding the inherited stdout open, then either hangs or
// exits. The grandchild's pid is the parent's first line of output.
const script = (parentExits: boolean) => `
const { spawn } = require('node:child_process');
const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
process.stdout.write(g.pid + '\\n');
${parentExits ? 'process.exit(0);' : 'setInterval(() => {}, 1000);'}
`;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};
async function gone(pid: number, withinMs: number): Promise<boolean> {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

describe.skipIf(process.platform === 'win32')('runProcess (A14)', () => {
  it('settles on the deadline though a descendant holds the pipes, with the timeout outranking any code, and ends the tree', async () => {
    const started = Date.now();
    const r = await runProcess(process.execPath, ['-e', script(false)], { cwd: process.cwd(), timeoutMs: 1000 });
    expect(Date.now() - started).toBeLessThan(4000);
    expect(r.timedOut).toBe(true);
    expect(r.code).toBeNull();
    const pid = Number(r.stdout.split('\n')[0]);
    expect(pid).toBeGreaterThan(0);
    expect(await gone(pid, 3000)).toBe(true);
  });

  it('a parent that exits while its child holds the pipes settles at once, and the child is ended', async () => {
    const started = Date.now();
    const r = await runProcess(process.execPath, ['-e', script(true)], { cwd: process.cwd(), timeoutMs: 20_000 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(r).toMatchObject({ code: 0, timedOut: false });
    expect(await gone(Number(r.stdout.split('\n')[0]), 3000)).toBe(true);
  });

  it('settles on the deadline even when a descendant left the group and keeps the pipes open', async () => {
    // the grandchild leads its own group (detached), so no group kill reaches it: only the deadline can settle
    const escaped = script(false).replace("{ stdio: ['ignore', 'inherit', 'inherit'] }", "{ stdio: ['ignore', 'inherit', 'inherit'], detached: true }");
    const started = Date.now();
    const r = await runProcess(process.execPath, ['-e', escaped], { cwd: process.cwd(), timeoutMs: 1000 });
    const pid = Number(r.stdout.split('\n')[0]);
    try {
      expect(Date.now() - started).toBeLessThan(4000);
      expect(r).toMatchObject({ code: null, timedOut: true });
    } finally {
      if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL'); // the test's own escaped process
    }
  });

  it('a missing binary resolves with code null and the error', async () => {
    const r = await runProcess('/nonexistent/izzy-ds-test-binary', [], { cwd: process.cwd(), timeoutMs: 1000 });
    expect(r.code).toBeNull();
    expect(r.timedOut).toBe(false);
    expect(r.stderr).toMatch(/ENOENT/);
  });
});
