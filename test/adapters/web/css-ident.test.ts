// PR #13 round 2, row 4: cssIdentName reads a CSS identifier as the CSS tokenizer does (CSS Syntax 3, "consume an
// escaped code point"). Every name below is a test input.
import { createContext, Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { cssAtRule, cssIdentEnd, cssIdentName, cssValueText, leadingFunction, selectedClasses } from '../../../src/adapters/web/source/css-ident.js';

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

// PR #13 round 3, finding 1: the value text postcss-value-parser reads, and the way back to the value as written.
describe('cssValueText', () => {
  it('writes each escape in its six-digit form, which no whitespace ends, and decodes a function name', () => {
    expect(cssValueText(String.raw`r\65 d 13p\78`).text).toBe(String.raw`r\000065d 13p\000078`);
    expect(cssValueText(String.raw`r\67 b(255,0,0)`).text).toBe('rgb(255,0,0)');
    expect(cssValueText(String.raw`v\61 r(--a\:b)`).text).toBe(String.raw`var(--a\00003ab)`);
    expect(cssValueText(String.raw`a\28 b(x)`).text).toBe(String.raw`a\000028b(x)`); // "(" isn't a name code point
    expect(cssValueText(String.raw`\31 0px(x)`).text).toBe('10px(x)');
  });

  it('leaves strings and comments as written, and maps every span back to the value', () => {
    const value = String.raw`"\61 " /* \62 */ r\67 b(1 2 3) #\66 00`;
    const t = cssValueText(value);
    expect(t.text).toBe(String.raw`"\61 " /* \62 */ rgb(1 2 3) #\00006600`);
    const at = t.text.indexOf('rgb(');
    expect(t.written(at, at + 'rgb(1 2 3)'.length)).toBe(String.raw`r\67 b(1 2 3)`);
    expect(t.written(t.text.indexOf('#'), t.text.length)).toBe(String.raw`#\66 00`);
    expect(t.written(0, t.text.length)).toBe(value);
  });
});

describe('cssAtRule', () => {
  it("joins a name postcss ended at a backslash with the params' leading identifier", () => {
    expect(cssAtRule('prop', String.raw`\65rty --x`, '')).toEqual({ name: 'property', params: '--x' });
    expect(cssAtRule('pr', String.raw`\6f perty --x`, '')).toEqual({ name: 'property', params: '--x' });
    expect(cssAtRule(String.raw`prop\65 rty`, '--x', ' ')).toEqual({ name: 'property', params: '--x' }); // postcss-scss
    expect(cssAtRule('property', '--x', ' ')).toEqual({ name: 'property', params: '--x' });
    expect(cssAtRule('media', String.raw`\28 x)`, ' ')).toEqual({ name: 'media', params: String.raw`\28 x)` });
  });
});

// PR #15 third Codex review (P2): a backslash before a newline is no escape (CSS Syntax 3), and the selector scanner
// stood still on it until the compile child's deadline. Each call runs under a vm timeout, so a stall fails the test
// (V8 stops the loop) instead of hanging it. Every selector below is a test input.
// one context and one compiled script, reused: a new context per call costs more than the scans themselves
const sandbox = createContext({ run: (): unknown => undefined });
const callRun = new Script('run()');
const capped = <T>(run: () => T, ms = 50): T => {
  (sandbox as { run: () => unknown }).run = run;
  return callRun.runInContext(sandbox, { timeout: ms }) as T;
};

describe('selectedClasses never stands still', () => {
  it.each([
    ['LF', '\n'],
    ['CR', '\r'],
    ['CRLF', '\r\n'],
    ['FF', '\f'],
  ])('reads past a backslash before a newline (%s), as a delimiter', (_, newline) => {
    const start = performance.now();
    expect(capped(() => selectedClasses(`:is(.real, x\\${newline}.p-4)`))).toEqual(['real', 'p-4']);
    expect(performance.now() - start).toBeLessThan(50);
  });

  // a property-style fuzz: random strings over the characters the scanners treat specially, each scanner capped
  it('finishes every random input in time, in every scanner of css-ident.ts', { timeout: 60_000 }, () => {
    let seed = 0x2f6e2b1; // mulberry32: every bit of its output varies, so each pair of symbols turns up
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
    const alphabet = ['\\', '\n', '\r', '\f', ' ', '\t', '(', ')', '[', ']', '"', "'", '.', ':', ',', '>', '/', '*', '=', '-', '_', 'a', 'p', '4', 'f', '0', 'é', '\u{1F600}', '\0', ';', '{', '}', 'is', 'not', 'url(', 'calc('];
    for (let n = 0; n < 3000; n++) {
      const length = next() % 40;
      let text = '';
      for (let k = 0; k < length; k++) text += alphabet[next() % alphabet.length];
      const at = length === 0 ? 0 : next() % text.length;
      const scans: (() => unknown)[] = [() => selectedClasses(text), () => cssIdentName(text), () => cssIdentEnd(text, at), () => cssValueText(text).text, () => leadingFunction(text)];
      for (const scan of scans) {
        try {
          capped(scan, 250); // far above a scan's microseconds, so a loaded machine never trips it; a stall always does
        } catch (err) {
          const message = (err as { message?: unknown }).message; // the vm's error comes from another realm
          if (typeof message === 'string' && /timed out/.test(message)) throw new Error(`stood still on ${JSON.stringify(text)} (at ${at}): ${message}`);
          throw err;
        }
      }
    }
  });
});
