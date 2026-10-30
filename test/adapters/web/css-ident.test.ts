// PR #13 round 2, row 4: cssIdentName reads a CSS identifier as the CSS tokenizer does (CSS Syntax 3, "consume an
// escaped code point"). Every name below is a test input.
import { describe, expect, it } from 'vitest';
import { cssIdentName } from '../../../src/adapters/web/source/css-ident.js';

describe('cssIdentName', () => {
  it('leaves a name without escapes as it is, non-ASCII included', () => {
    expect(cssIdentName('--izzy-font-weight-body')).toBe('--izzy-font-weight-body');
    expect(cssIdentName('--ç-größe')).toBe('--ç-größe');
  });

  it('decodes a hex escape, with the one whitespace that ends it', () => {
    expect(cssIdentName(String.raw`--izzy-font-weight-bod\79`)).toBe('--izzy-font-weight-body');
    expect(cssIdentName(String.raw`--bod\79 x`)).toBe('--bodyx');
    expect(cssIdentName(String.raw`--bod\79  x`)).toBe('--body x');
    expect(cssIdentName('--a\\62\r\nc')).toBe('--abc'); // CRLF is one whitespace
    expect(cssIdentName('--a\\62\tc')).toBe('--abc');
    expect(cssIdentName(String.raw`\2d\2d x`)).toBe('--x');
    expect(cssIdentName(String.raw`--a\000062`)).toBe('--ab');
    expect(cssIdentName(String.raw`--a\0000621`)).toBe('--ab1'); // at most six hex digits
    expect(cssIdentName(String.raw`--a\1F600`)).toBe('--a\u{1F600}');
  });

  it('gives U+FFFD for zero, a surrogate, a code point past U+10FFFF and a trailing backslash', () => {
    expect(cssIdentName(String.raw`--a\0`)).toBe('--a�');
    expect(cssIdentName(String.raw`--a\d800`)).toBe('--a�');
    expect(cssIdentName(String.raw`--a\110000`)).toBe('--a�');
    expect(cssIdentName('--a\\')).toBe('--a�');
  });

  it('decodes a backslash and any other character to that character', () => {
    expect(cssIdentName(String.raw`--a\:b`)).toBe('--a:b');
    expect(cssIdentName(String.raw`--a\\b`)).toBe(String.raw`--a\b`);
    expect(cssIdentName(String.raw`--\g`)).toBe('--g');
    expect(cssIdentName('--a\\\u{1F600}')).toBe('--a\u{1F600}');
  });

  it('decodes once: an escaped backslash stays a backslash', () => {
    expect(cssIdentName(String.raw`--a\5c 62`)).toBe(String.raw`--a\62`);
  });
});
