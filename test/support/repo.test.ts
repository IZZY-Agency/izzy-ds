// The test helpers' own temp folders: a helper that fails halfway removes what it made, so a failing test leaves
// nothing in the temp directory. File names and contents are test inputs.
import { mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { makeRepo } from './repo.js';

// Every export keeps its real implementation; the spy only records the folder makeRepo made.
vi.mock(import('node:fs/promises'), { spy: true });

describe('makeRepo', () => {
  it('removes the folder it made when a file it was given cannot be written', async () => {
    vi.mocked(mkdtemp).mockClear();
    await expect(makeRepo({ 'a.txt': 'a\n', 'we\\ird.txt': 'x\n' })).rejects.toThrow(); // writeFileSafe refuses a backslash
    const made = await vi.mocked(mkdtemp).mock.results[0]!.value;
    expect(typeof made).toBe('string');
    expect(existsSync(made as string)).toBe(false);
  });
});
