// The test helpers' own temp folders: a helper that fails halfway removes what it made at once, rather than leaving it
// for the end of the test (test/helpers/temp.ts). File names and contents are test inputs.
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../helpers/temp.js';
import { makeRepo } from './repo.js';

// Every export keeps its real implementation; the spy only records the folder makeRepo made.
vi.mock(import('../helpers/temp.js'), { spy: true });

describe('makeRepo', () => {
  it('removes the folder it made when a file it was given cannot be written', async () => {
    vi.mocked(tempDir).mockClear();
    await expect(makeRepo({ 'a.txt': 'a\n', 'we\\ird.txt': 'x\n' })).rejects.toThrow(); // writeFileSafe refuses a backslash
    const made = vi.mocked(tempDir).mock.results[0]!.value as string;
    expect(made).toMatch(/izzy-ds-test-/);
    expect(existsSync(made)).toBe(false);
  });
});
