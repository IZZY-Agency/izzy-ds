import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareTools, loadCompat, type Compat } from '../../src/core/compat.js';

// Test input: a small compat manifest, not the real one.
const compat: Compat = { izzyDs: '0.0.0', tools: { stylelint: '17.16.0', swiftlint: '0.65.1' } };

describe('compareTools', () => {
  it('returns [] when every listed tool matches exactly', () => {
    expect(compareTools({ stylelint: '17.16.0', swiftlint: '0.65.1' }, compat, ['stylelint', 'swiftlint'])).toEqual([]);
  });

  it('reports a mismatch with expected and installed versions', () => {
    expect(compareTools({ stylelint: '17.15.0' }, compat, ['stylelint'])).toEqual([
      { tool: 'stylelint', expected: '17.16.0', installed: '17.15.0' },
    ]);
  });

  it('reports installed null for a null value and for an absent key', () => {
    expect(compareTools({ stylelint: null }, compat, ['stylelint', 'swiftlint'])).toEqual([
      { tool: 'stylelint', expected: '17.16.0', installed: null },
      { tool: 'swiftlint', expected: '0.65.1', installed: null },
    ]);
  });

  it('ignores tools not in its tools argument', () => {
    expect(compareTools({ stylelint: '1.0.0', swiftlint: '0.65.1' }, compat, ['swiftlint'])).toEqual([]);
  });

  it('throws for a requested tool missing from compat', () => {
    expect(() => compareTools({}, compat, ['no-such-tool'])).toThrow(new Error('tool not in compat: no-such-tool'));
  });

  it('reads only own properties: an inherited name is not a tool, and an inherited value is not a version', () => {
    for (const tool of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
      expect(() => compareTools({}, compat, [tool]), tool).toThrow(new Error(`tool not in compat: ${tool}`));
    }
    expect(compareTools({}, compat, ['stylelint'])).toEqual([{ tool: 'stylelint', expected: '17.16.0', installed: null }]);
    // test input: a tool named like an Object.prototype member, listed in compat but not installed
    const proto: Compat = { izzyDs: '0.0.0', tools: { constructor: '1.0.0' } };
    expect(compareTools({}, proto, ['constructor'])).toEqual([{ tool: 'constructor', expected: '1.0.0', installed: null }]);
  });
});

describe('loadCompat', () => {
  it('reads the shipped compat.json', async () => {
    const c = await loadCompat();
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(c.tools['style-dictionary']).toBe('5.7.1');
    expect(c.izzyDs).toBe(pkg.version);
  });
});
