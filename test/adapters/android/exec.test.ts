import { describe, expect, it } from 'vitest';
import { MAX_OUTPUT, OutputCapture, runProcess } from '../../../src/adapters/android/exec.js';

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

describe('OutputCapture (S19, issue #107)', () => {
  it('keeps everything under the cap, decoded once', () => {
    const c = new OutputCapture(64);
    const e = Buffer.from('é'); // two bytes, split across two chunks
    c.push(Buffer.from('a'));
    c.push(e.subarray(0, 1));
    c.push(e.subarray(1));
    expect(c.text()).toBe('aé');
  });
  it('over the cap keeps its head and its tail, with a marker between, cut on character boundaries', () => {
    const c = new OutputCapture(32);
    c.push(Buffer.from('HEAD-é-'));
    for (let i = 0; i < 100; i++) c.push(Buffer.from('middle '));
    c.push(Buffer.from('-é-THE END'));
    const t = c.text();
    expect(t.startsWith('HEAD-é')).toBe(true);
    expect(t.endsWith('-é-THE END')).toBe(true);
    expect(t).toMatch(/\[izzy-ds: \d+ bytes of this output were dropped here\]/);
    expect(t).not.toContain('�');
  });
});

// Test inputs. A cap of 8 keeps a head of 4 bytes and a tail of 4; a cap of 9 gives the tail the fifth.
describe('OutputCapture: exact output and counts (T08)', () => {
  const marker = (dropped: number) => `\n[izzy-ds: ${dropped} bytes of this output were dropped here]\n`;
  // whole, and one byte at a time: the same output
  const captured = (max: number, input: string): string[] =>
    [[Buffer.from(input)], [...Buffer.from(input)].map((b) => Buffer.from([b]))].map((chunks) => {
      const c = new OutputCapture(max);
      for (const chunk of chunks) c.push(chunk);
      return c.text();
    });
  const expectText = (max: number, input: string, text: string) => expect(captured(max, input), JSON.stringify(input)).toEqual([text, text]);
  const CHARS = ['é', '€', '😀']; // 2, 3 and 4 bytes of UTF-8

  it('says it was cut from the first byte over the cap, not at it', () => {
    const c = new OutputCapture(8);
    c.push(Buffer.from('abcdefgh'));
    expect(c.cut).toBe(false);
    c.push(Buffer.from('i'));
    expect(c.cut).toBe(true);
  });

  it('at the cap keeps every byte, odd caps too', () => {
    expectText(8, 'abcdefgh', 'abcdefgh');
    expectText(9, 'abcdefghi', 'abcdefghi');
    expectText(8, 'abc€ab', 'abc€ab');
  });

  it('one byte over the cap drops one byte', () => {
    expectText(8, 'abcdefghi', `abcd${marker(1)}fghi`);
    expectText(9, 'abcdefghij', `abcd${marker(1)}fghij`);
  });

  it('a character the head boundary splits is left out whole and counted; one that ends on it stays', () => {
    for (const char of CHARS) {
      const size = Buffer.byteLength(char);
      for (let held = 1; held < size && held <= 4; held++) {
        const before = 'a'.repeat(4 - held);
        const input = `${before}${char}${'x'.repeat(20)}WXYZ`;
        expectText(8, input, `${before}${marker(Buffer.byteLength(input) - before.length - 4)}WXYZ`);
      }
      const whole = `${'a'.repeat(4 - size)}${char}`;
      expectText(8, `${whole}${'x'.repeat(20)}WXYZ`, `${whole}${marker(20)}WXYZ`);
    }
    expectText(8, 'a😀zzzz', `a${marker(4)}zzzz`);
  });

  it('a character the tail boundary splits is left out whole and counted; one that starts on it stays', () => {
    for (const char of CHARS) {
      const size = Buffer.byteLength(char);
      for (let inTail = 1; inTail < size; inTail++) {
        const after = 'z'.repeat(4 - inTail);
        const input = `HEAD${'x'.repeat(20)}${char}${after}`;
        expectText(8, input, `HEAD${marker(Buffer.byteLength(input) - 4 - after.length)}${after}`);
      }
      const whole = `${char}${'z'.repeat(4 - size)}`;
      expectText(8, `HEAD${'x'.repeat(20)}${whole}`, `HEAD${marker(20)}${whole}`);
    }
  });
});

describe.skipIf(process.platform === 'win32')('runProcess output (S19, issue #107)', () => {
  it('keeps the last line of a stderr far over the cap', async () => {
    // 17 MiB of noise, then the cause on the last line; exitCode, not exit(), so a pipe write is never cut short
    const noisy = "const line = 'x'.repeat(1023) + '\\n'; for (let i = 0; i < 17 * 1024; i++) process.stderr.write(line); process.stderr.write('THE REAL CAUSE\\n'); process.exitCode = 1;";
    const r = await runProcess(process.execPath, ['-e', noisy], { cwd: process.cwd(), timeoutMs: 60_000 });
    expect(r.code).toBe(1);
    expect(r.stderr.endsWith('THE REAL CAUSE\n')).toBe(true);
    expect(Buffer.byteLength(r.stderr)).toBeLessThan(MAX_OUTPUT + 200);
    expect(r.cut).toEqual(['stderr']);
  }, 60_000);
  it('says that a stdout over the cap was cut, though the tool ended well; the cap counts bytes', async () => {
    // 17 MiB in 8.5 Mi characters: over a cap of 16 Mi bytes, under one of as many characters
    const wide = "const line = 'é'.repeat(512); for (let i = 0; i < 17 * 1024; i++) process.stdout.write(line);";
    const r = await runProcess(process.execPath, ['-e', wide], { cwd: process.cwd(), timeoutMs: 60_000 });
    expect(r).toMatchObject({ code: 0, timedOut: false, cut: ['stdout'] });
    expect(r.stdout).not.toContain('\ufffd');
  }, 60_000);
  it('a character split across two writes is not corrupted', async () => {
    const split = "process.stdout.write(Buffer.from([0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x0a])), 100);";
    const r = await runProcess(process.execPath, ['-e', split], { cwd: process.cwd(), timeoutMs: 10_000 });
    expect(r).toEqual({ code: 0, stdout: 'é\n', stderr: '', timedOut: false, cut: [] });
  });
});
