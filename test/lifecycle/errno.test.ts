// PR #21 review (area 2): one errno helper pair for the lifecycle, null-safe, and one line/plural for the CLI.
import { describe, expect, it } from 'vitest';
import { line, plural } from '../../src/cli/command-io.js';
import { codeOf, isMissing } from '../../src/lifecycle/errno.js';

describe('codeOf and isMissing', () => {
  it('read an fs error, and never throw on a thrown null, undefined or a value with no string code', () => {
    const enoent = Object.assign(new Error('gone (test input)'), { code: 'ENOENT' });
    const enotdir = Object.assign(new Error('a file on the way (test input)'), { code: 'ENOTDIR' });
    const eacces = Object.assign(new Error('denied (test input)'), { code: 'EACCES' });
    expect([codeOf(enoent), isMissing(enoent), isMissing(enotdir), isMissing(eacces)]).toEqual(['ENOENT', true, true, false]);
    for (const thrown of [null, undefined, 'ENOENT', 42, { code: 2 }]) {
      expect(codeOf(thrown)).toBe('');
      expect(isMissing(thrown)).toBe(false);
    }
  });
});

describe('line and plural', () => {
  it('end each line with a line break, its control characters escaped, and count with an s unless one', () => {
    expect(line('izzy-ds sync: done')).toBe('izzy-ds sync: done\n');
    expect(line('a\u001b[31mb')).not.toContain('\u001b');
    expect([plural(0, 'step'), plural(1, 'step'), plural(2, 'conflict')]).toEqual(['0 steps', '1 step', '2 conflicts']);
  });
});
