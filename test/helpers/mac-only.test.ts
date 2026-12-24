// The rule for a test whose host lacks something: skipped, except in the CI jobs that are there to run it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canRun, skipOrFail } from './mac-only.js';

afterEach(() => { vi.unstubAllEnvs(); });
const context = () => {
  const said: (string | undefined)[] = [];
  return { said, skip: (note?: string): never => { said.push(note); throw new Error('skipped'); } };
};

describe('what a Mac-only test needs is missing', () => {
  it.each(['', '0'])('IZZY_DS_REQUIRE_MAC_TESTS=%j: the test is skipped, with the reason', (value) => {
    vi.stubEnv('IZZY_DS_REQUIRE_MAC_TESTS', value);
    const ctx = context();
    expect(() => skipOrFail(ctx, 'no HFS+ volume')).toThrow('skipped');
    expect(ctx.said).toEqual(['no HFS+ volume']);
    expect(canRun(false, 'no checker')).toBe(false);
  });
  it('IZZY_DS_REQUIRE_MAC_TESTS=1: it fails, with the reason and the cause', () => {
    vi.stubEnv('IZZY_DS_REQUIRE_MAC_TESTS', '1');
    const ctx = context();
    const cause = new Error('hdiutil: test input');
    let err: unknown;
    try { skipOrFail(ctx, 'no HFS+ volume', cause); } catch (e) { err = e; }
    expect(err).toMatchObject({ message: 'IZZY_DS_REQUIRE_MAC_TESTS=1, but no HFS+ volume', cause });
    expect(ctx.said).toEqual([]);
    expect(() => canRun(false, 'no checker')).toThrow('IZZY_DS_REQUIRE_MAC_TESTS=1, but no checker');
  });
  it('what is there runs either way', () => {
    for (const value of ['', '1']) {
      vi.stubEnv('IZZY_DS_REQUIRE_MAC_TESTS', value);
      expect(canRun(true, 'no checker')).toBe(true);
    }
  });
});
