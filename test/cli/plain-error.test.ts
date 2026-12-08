import { describe, expect, it, vi } from 'vitest';
import { ConfigError } from '../../src/core/config.js';

// The catch-all branch of src/cli/index.ts: an error that is not a CommanderError, such as the ConfigError a
// command's action lets through. buildProgram is replaced by one whose parse rejects with it; the entry module
// then runs for real. The ConfigError's field and message are test inputs.
describe('cli entry', () => {
  it('exits 2 with exactly one "error: <message>" line on stderr, no stack', async () => {
    const err = new ConfigError('prefix', 'must match /^[a-z][a-z0-9]*$/');
    vi.doMock('../../src/cli/program.js', () => ({ buildProgram: () => ({ parseAsync: () => Promise.reject(err) }) }));
    const written: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    const before = process.exitCode;
    let exitCode: typeof process.exitCode;
    try {
      await import('../../src/cli/index.js');
      exitCode = process.exitCode;
    } finally {
      process.exitCode = before; // the test runner's own process must not exit 2
      write.mockRestore();
      vi.doUnmock('../../src/cli/program.js');
    }
    expect(exitCode).toBe(2);
    expect(written).toEqual(['error: prefix: must match /^[a-z][a-z0-9]*$/\n']);
  });

  it('escapes terminal controls in the message, so it stays one line and sends the terminal nothing', async () => {
    // a message carrying an OSC title sequence and a newline, as repo text in an unmapped error could (test input)
    const err = new Error('bad key \x1b]0;x\x07\nsecond line');
    vi.resetModules(); // the entry module runs again
    vi.doMock('../../src/cli/program.js', () => ({ buildProgram: () => ({ parseAsync: () => Promise.reject(err) }) }));
    const written: string[] = [];
    const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    const before = process.exitCode;
    let exitCode: typeof process.exitCode;
    try {
      await import('../../src/cli/index.js');
      exitCode = process.exitCode;
    } finally {
      process.exitCode = before; // the test runner's own process must not exit 2
      write.mockRestore();
      vi.doUnmock('../../src/cli/program.js');
    }
    expect(exitCode).toBe(2);
    expect(written).toEqual(['error: bad key \\u{001B}]0;x\\u{0007}\\u{000A}second line\n']);
  });
});
