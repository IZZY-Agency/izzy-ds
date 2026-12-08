// test/helpers/temp.ts, the one way tests make temp folders: each is removed after the test that made it, through
// vitest's onTestFinished, which runs even when the test times out (its own `finally` doesn't: vitest moves on and
// ends the worker); one made outside a test (a beforeAll, a module's top level) is removed after the file. A test that
// times out on purpose has no place in the suite: test/leak-check/ (npm run test:leaks) checks that case. Folder names
// below are test inputs.
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from './temp.js';

let shared: string;
beforeAll(() => {
  shared = tempDir('izzy-temp-shared-');
});

describe('tempDir', () => {
  let made = '';
  let locked = '';

  it('makes a folder in the temp directory, named with the prefix', () => {
    made = tempDir('izzy-temp-test-');
    expect(existsSync(made)).toBe(true);
    expect(path.basename(made)).toMatch(/^izzy-temp-test-/);
  });

  it('removed it when the test that made it finished', () => {
    expect(made).not.toBe('');
    expect(existsSync(made)).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('makes one whose test locks a folder in it and never unlocks it', () => {
    locked = tempDir('izzy-temp-locked-');
    mkdirSync(path.join(locked, 'inner'));
    chmodSync(path.join(locked, 'inner'), 0o000);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('removed that one too', () => {
    expect(locked).not.toBe('');
    expect(existsSync(locked)).toBe(false);
  });

  it('keeps one made outside a test (in a beforeAll) for the whole file', () => {
    expect(existsSync(shared)).toBe(true);
  });

  it('makes one under another parent folder', () => {
    const inner = tempDir('child-', shared);
    expect(path.dirname(inner)).toBe(shared);
  });
});
