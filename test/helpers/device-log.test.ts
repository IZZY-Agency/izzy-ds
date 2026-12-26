import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_OUTPUT } from '../../src/adapters/android/exec.js';
import { keepOutput } from './device-log.js';
import { tempDir } from './temp.js';

const node = (code: string) => ['-e', code];

// Issue #244: the log kept of a failed run had no middle, where the focus was lost, as runProcess holds the ends of a long output
describe('the output of a program, kept in a file', () => {
  it('is whole when it is longer than what runProcess keeps, and its end is given', async () => {
    const file = path.join(tempDir('izzy-ds-device-log-'), 'made', 'log.txt');
    const lines = Math.ceil((MAX_OUTPUT * 1.25) / 100);
    // a thousand lines a write: one write a line took longer than a test may on a busy computer
    const program = `const line = (i) => String(i).padEnd(99, '.') + '\\n'; let i = 0;
      (function go() {
        while (i < ${lines}) {
          let text = '';
          for (const until = Math.min(i + 1000, ${lines}); i < until; i++) text += line(i);
          if (!process.stdout.write(text)) return process.stdout.once('drain', go);
        }
      })()`;
    const end = await keepOutput(process.execPath, node(program), { file, timeoutMs: 30_000 });
    expect(statSync(file).size).toBe(lines * 100);
    const kept = readFileSync(file, 'utf8').split('\n');
    expect(kept.findIndex((l, i) => i < lines && Number.parseInt(l, 10) !== i)).toBe(-1);
    expect(end.endsWith(`${String(lines - 1).padEnd(99, '.')}\n`)).toBe(true);
    expect(end.length).toBeLessThan(100_000);
  });

  it('keeps what a program wrote that did not end in time, and says that it is cut', async () => {
    const file = path.join(tempDir('izzy-ds-device-log-'), 'log.txt');
    const end = await keepOutput(process.execPath, node("process.stdout.write('first line\\n'); setInterval(() => {}, 1000)"), { file, timeoutMs: 1500 });
    expect(readFileSync(file, 'utf8')).toMatch(/^first line\n.*did not end within 1.5 s: what is above is all it gave\n$/);
    expect(end).toBe(readFileSync(file, 'utf8'));
  });

  it('says in the file what a program that fails said', async () => {
    const file = path.join(tempDir('izzy-ds-device-log-'), 'log.txt');
    expect(await keepOutput(process.execPath, node("process.stderr.write('no devices found'); process.exitCode = 1"), { file, timeoutMs: 30_000 })).toMatch(/ended with 1: no devices found\n$/);
  });

  it('says in the file that a program could not start', async () => {
    const file = path.join(tempDir('izzy-ds-device-log-'), 'log.txt');
    expect(await keepOutput(path.join(path.dirname(file), 'no-such-program'), [], { file, timeoutMs: 30_000 })).toMatch(/could not run: .*ENOENT/);
    expect(existsSync(file)).toBe(true);
  });
});
