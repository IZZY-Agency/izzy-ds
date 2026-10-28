// Every string literal escaped in this suite is a test input, not real data.
import { describe, expect, it } from 'vitest';
import { parse as yamlParse } from 'yaml';
import {
  EscapeError,
  cssIdent,
  cssString,
  jsonString,
  kotlinIdentifier,
  kotlinString,
  markdownInline,
  swiftIdentifier,
  swiftString,
  xmlAttr,
  xmlText,
  yamlScalar,
} from '../../src/core/escape.js';

// test input
const INPUTS: readonly string[] = [
  'a"b',
  'a\\b',
  'line1\nline2',
  '*/',
  '${x}',
  '\\(x)',
  '$x',
  'a\tb',
  'a\rb',
  'a b',
  'é ü 漢 🙂',
  '',
];

// test input: line and paragraph separators, NEL, and the bidi controls of Trojan Source (CVE-2021-42574)
const INVISIBLES = 'a\u0085b\u2028c\u2029d\u202Ae\u202Bf\u202Cg\u202Dh\u202Ei\u2066j\u2067k\u2068l\u2069m';
const SOURCE_INVISIBLE = /[\u0085\u2028\u2029\u202A-\u202E\u2066-\u2069]/;

// ---------- unescape helpers, one per language ----------

function fail(lang: string, out: string, why: string): never {
  throw new Error(`${lang}: ${why} in ${JSON.stringify(out)}`);
}

function stripQuotes(lang: string, out: string): string {
  if (out.length < 2 || !out.startsWith('"') || !out.endsWith('"')) fail(lang, out, 'not double-quoted');
  return out.slice(1, -1);
}

/** CSS string: `\` + 1–6 hex digits + one optional space → that code point; `\` + any other character → it. */
function unescapeCss(out: string): string {
  const body = stripQuotes('css', out);
  let res = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"' || c === '\n' || c === '\r' || c === '\f') fail('css', out, `raw ${JSON.stringify(c)}`);
    if (c !== '\\') {
      res += c;
      continue;
    }
    const hex = /^[0-9a-fA-F]{1,6}/.exec(body.slice(i + 1));
    if (hex) {
      res += String.fromCodePoint(parseInt(hex[0], 16));
      i += hex[0].length;
      if (body[i + 1] === ' ') i++;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined || next === '\n' || next === '\r' || next === '\f') fail('css', out, 'dangling backslash');
    res += next;
    i++;
  }
  return res;
}

/** Swift single-line literal: only `\\ \" \n \r \t \0 \u{hex}`; anything else after `\` (including `\(`) fails. */
function unescapeSwift(out: string): string {
  const body = stripQuotes('swift', out);
  const simple: Record<string, string> = { '\\': '\\', '"': '"', n: '\n', r: '\r', t: '\t', '0': '\0' };
  let res = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"' || c === '\n' || c === '\r') fail('swift', out, `raw ${JSON.stringify(c)}`);
    if (c !== '\\') {
      res += c;
      continue;
    }
    const next = body[i + 1] ?? '';
    if (next in simple) {
      res += simple[next];
      i++;
      continue;
    }
    const uni = /^u\{([0-9a-fA-F]{1,8})\}/.exec(body.slice(i + 1));
    if (!uni) fail('swift', out, `bad escape \\${next}`);
    res += String.fromCodePoint(parseInt(uni[1]!, 16));
    i += uni[0].length;
  }
  return res;
}

/** Kotlin literal: only `\\ \" \$ \n \r \t \b \' \uXXXX`; a `$` without `\` fails. */
function unescapeKotlin(out: string): string {
  const body = stripQuotes('kotlin', out);
  const simple: Record<string, string> = { '\\': '\\', '"': '"', $: '$', n: '\n', r: '\r', t: '\t', b: '\b', "'": "'" };
  let res = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"' || c === '\n' || c === '\r' || c === '$') fail('kotlin', out, `raw ${JSON.stringify(c)}`);
    if (c !== '\\') {
      res += c;
      continue;
    }
    const next = body[i + 1] ?? '';
    if (next in simple) {
      res += simple[next];
      i++;
      continue;
    }
    const uni = /^u([0-9a-fA-F]{4})/.exec(body.slice(i + 1));
    if (!uni) fail('kotlin', out, `bad escape \\${next}`);
    res += String.fromCharCode(parseInt(uni[1]!, 16));
    i += uni[0].length;
  }
  return res;
}

const XML_REF = /&(lt|gt|amp|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);/g;

/** XML: the five predefined entities, `&#N;` and `&#xH;`; any other `&` fails. */
function unescapeXml(out: string): string {
  if (out.replace(XML_REF, '').includes('&')) fail('xml', out, 'bare &');
  const named: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  return out.replace(XML_REF, (_m, ref: string) => {
    if (ref in named) return named[ref]!;
    return String.fromCodePoint(ref.startsWith('#x') ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10));
  });
}

/** What remains of XML output once every valid reference is removed: no raw character may hide in a reference. */
function xmlRaw(out: string): string {
  return out.replace(XML_REF, '');
}

const ROUND_TRIPS: readonly [string, (s: string) => string, (out: string) => string][] = [
  ['jsonString', jsonString, (out) => JSON.parse(out) as string],
  ['yamlScalar', yamlScalar, (out) => yamlParse(out) as string],
  ['cssString', cssString, unescapeCss],
  ['swiftString', swiftString, unescapeSwift],
  ['kotlinString', kotlinString, unescapeKotlin],
  ['xmlText', xmlText, unescapeXml],
  ['xmlAttr', xmlAttr, unescapeXml],
];

const STRING_FUNCTIONS: readonly [string, (s: string) => string][] = [
  ...ROUND_TRIPS.map(([name, fn]) => [name, fn] as [string, (s: string) => string]),
  ['markdownInline', markdownInline],
];

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

// ---------- tests ----------

describe('round trips', () => {
  it.each(ROUND_TRIPS)('%s round-trips every test input', (_name, escape, unescape) => {
    for (const input of [...INPUTS, INVISIBLES]) {
      expect(unescape(escape(input))).toBe(input);
    }
  });

  it('xmlAttr leaves no raw " < & \\n \\r \\t; xmlText leaves no raw < & \\r', () => {
    for (const input of [...INPUTS, '<a&b>"\'\n\r\t']) {
      expect(xmlRaw(xmlAttr(input))).not.toMatch(/["<&\n\r\t]/);
      expect(xmlRaw(xmlText(input))).not.toMatch(/[<&\r]/);
    }
  });

  it('yamlScalar is always one double-quoted line, even when long or multi-line', () => {
    // test input
    const long = ['x'.repeat(200), 'word '.repeat(60), 'a long line that ends with a newline\n'.repeat(5), '--- x', '...', '# c', 'null', 'true', '1'];
    for (const input of [...INPUTS, ...long]) {
      const out = yamlScalar(input);
      expect(out.startsWith('"') && out.endsWith('"')).toBe(true);
      expect(out).not.toMatch(/[\n\r]/);
      expect(yamlParse(out)).toBe(input);
    }
  });

  it('yamlScalar never writes a non-printable or YAML 1.1 line-break character raw', () => {
    // U+0080–U+009F (NEL among them), U+FFFE, U+FFFF, LS U+2028 and PS U+2029
    const cps = [...Array.from({ length: 0x20 }, (_v, i) => 0x80 + i), 0xfffe, 0xffff, 0x2028, 0x2029];
    for (const cp of cps) {
      const ch = String.fromCharCode(cp);
      // test input: the character alone, between letters, and after a space (which LS would drop in YAML 1.1)
      for (const input of [ch, `a${ch}b`, `a ${ch} b`, `\\${ch}`]) {
        const out = yamlScalar(input);
        expect(out.includes(ch), `raw ${cp.toString(16)} in ${JSON.stringify(out)}`).toBe(false);
        expect(yamlParse(out)).toBe(input);
      }
    }
    const bs = '\\';
    expect(yamlScalar(`a${String.fromCharCode(0x85)}b`)).toBe(`"a${bs}Nb"`);
    expect(yamlScalar(`a${String.fromCharCode(0x2028)}b`)).toBe(`"a${bs}Lb"`);
    expect(yamlScalar(`a${String.fromCharCode(0x2029)}b`)).toBe(`"a${bs}Pb"`);
    expect(yamlScalar(`a${String.fromCharCode(0x80)}b`)).toBe(`"a${bs}x80b"`);
    expect(yamlScalar(`a${String.fromCharCode(0x9f)}b`)).toBe(`"a${bs}x9Fb"`);
    expect(yamlScalar(`a${String.fromCharCode(0xfffe)}b`)).toBe(`"a${bs}uFFFEb"`);
  });
});

describe('exact outputs', () => {
  it('escapes XML text and attributes', () => {
    expect(xmlText('<a&b>')).toBe('&lt;a&amp;b&gt;');
    expect(xmlText('a\rb')).toBe('a&#13;b');
    expect(xmlAttr('"')).toBe('&quot;');
    expect(xmlAttr("'")).toBe('&apos;');
    expect(xmlAttr('a\nb\tc\rd')).toBe('a&#10;b&#9;c&#13;d');
  });

  it('escapes Swift and Kotlin interpolation', () => {
    expect(swiftString('\\(x)')).toBe('"\\\\(x)"');
    expect(swiftString('a"b\nc')).toBe('"a\\"b\\nc"');
    expect(kotlinString('${x}')).toBe('"\\${x}"');
    expect(kotlinString('$x')).toBe('"\\$x"');
  });

  it('escapes CSS strings, with a space after every hex escape', () => {
    expect(cssString('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(cssString('a\nb')).toBe('"a\\a b"');
    expect(cssString('a\tb')).toBe('"a\\9 b"');
  });

  it('jsonString is JSON.stringify', () => {
    for (const input of INPUTS) expect(jsonString(input)).toBe(JSON.stringify(input));
  });
});

describe('source literals never carry invisible or bidi characters raw', () => {
  it.each([
    ['cssString', cssString],
    ['swiftString', swiftString],
    ['kotlinString', kotlinString],
  ] as const)('%s escapes them', (_name, fn) => {
    expect(fn(INVISIBLES)).not.toMatch(SOURCE_INVISIBLE);
  });

  it('uses each language’s Unicode escape', () => {
    expect(swiftString('a\u202Eb')).toBe('"a\\u{202E}b"');
    expect(kotlinString('a\u202Eb')).toBe('"a\\u202Eb"');
    expect(cssString('a\u202Eb')).toBe('"a\\202e b"');
  });

  it('cssString never emits "<", so it is safe inside an HTML <style> element', () => {
    // test input
    const out = cssString('</style><script>x</script>');
    expect(out).not.toContain('<');
    expect(unescapeCss(out)).toBe('</style><script>x</script>');
  });
});

describe('rejected input', () => {
  it.each(STRING_FUNCTIONS)("%s throws EscapeError on 'a\\u0000b' and 'a\\u001bb'", (_name, fn) => {
    for (const input of ['a\u0000b', 'a\u001bb']) {
      const err = thrown(() => fn(input));
      expect(err).toBeInstanceOf(EscapeError);
      expect((err as Error).name).toBe('EscapeError');
    }
  });

  it.each(STRING_FUNCTIONS)('%s throws on every other C0 control and DEL, and accepts \\n \\r \\t', (_name, fn) => {
    for (let cp = 0; cp <= 0x1f; cp++) {
      const input = `a${String.fromCharCode(cp)}b`;
      if (cp === 0x09 || cp === 0x0a || cp === 0x0d) expect(() => fn(input)).not.toThrow();
      else expect(() => fn(input)).toThrow(EscapeError);
    }
    expect(() => fn('a\u007fb')).toThrow(EscapeError);
    expect(() => fn('a\u0080b')).not.toThrow();
  });

  it.each(STRING_FUNCTIONS)('%s throws on a lone surrogate, which no UTF-8 file can hold', (_name, fn) => {
    // test input
    for (const input of ['a\uD800b', 'a\uDC00', '\uD83D']) expect(() => fn(input)).toThrow(EscapeError);
    expect(() => fn('🙂')).not.toThrow();
  });

  it('xmlText and xmlAttr throw on U+FFFE and U+FFFF, which are not XML characters', () => {
    for (const fn of [xmlText, xmlAttr]) {
      expect(() => fn('a\uFFFEb')).toThrow(EscapeError);
      expect(() => fn('a\uFFFFb')).toThrow(EscapeError);
      expect(() => fn('a\uFFFDb')).not.toThrow();
    }
  });

  it('the error message names the code point, never the raw text', () => {
    const err = thrown(() => jsonString('a\u001bb')) as Error;
    expect(err.message).toContain('U+001B');
    expect(err.message).not.toContain('\u001b');
  });
});

describe('markdownInline', () => {
  it('escapes every special character', () => {
    expect(markdownInline('a\\b`c*d_e[f]g(h)i<j>k#l|m&n!o~p')).toBe(
      'a\\\\b\\`c\\*d\\_e\\[f\\]g\\(h\\)i\\<j\\>k\\#l\\|m\\&n\\!o\\~p',
    );
  });

  it('escapes a leading block marker', () => {
    expect(markdownInline('- x')).toBe('\\- x');
    expect(markdownInline('+ x')).toBe('\\+ x');
    expect(markdownInline('= x')).toBe('\\= x');
    expect(markdownInline('12. x')).toBe('12\\. x');
    expect(markdownInline('3) x')).toBe('3\\) x');
    expect(markdownInline('a-b')).toBe('a-b');
    expect(markdownInline('a 1. b')).toBe('a 1. b');
    expect(markdownInline('---')).toBe('\\---');
    expect(markdownInline('  - x')).toBe('\\- x');
    expect(markdownInline('    - x')).toBe('\\- x');
    expect(markdownInline(' 1. x')).toBe('1\\. x');
  });

  it('can never open an indented code block or end in a hard break', () => {
    expect(markdownInline('    x')).toBe('x');
    expect(markdownInline('\tx')).toBe('x');
    expect(markdownInline('\n\n\n\nx')).toBe('x');
    expect(markdownInline(' \t x \t ')).toBe('x');
    expect(markdownInline('x  ')).toBe('x');
    expect(markdownInline('x\n')).toBe('x');
    expect(markdownInline('a    b')).toBe('a    b');
    expect(markdownInline(' \n\t')).toBe('');
  });

  it('keeps one line', () => {
    expect(markdownInline('x\n# h')).toBe('x \\# h');
    expect(markdownInline('a\r\nb')).toBe('a b');
    expect(markdownInline('a\rb')).toBe('a b');
    expect(markdownInline('x\n- y\n---')).toBe('x - y ---');
  });

  it('replaces bidi embeddings and overrides (U+202A–U+202E) with U+FFFD, and keeps isolates and marks', () => {
    // test input: each embedding/override control between two letters
    for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e]) {
      expect(markdownInline(`a${String.fromCodePoint(cp)}b`), cp.toString(16)).toBe('a\uFFFDb');
    }
    // isolates (U+2066–U+2069) and the LRM/RLM marks are legitimate in right-to-left text
    for (const cp of [0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f]) {
      const ch = String.fromCodePoint(cp);
      expect(markdownInline(`a${ch}b`), cp.toString(16)).toBe(`a${ch}b`);
    }
  });

  it('leaves plain text alone', () => {
    expect(markdownInline('é ü 漢 🙂')).toBe('é ü 漢 🙂');
    expect(markdownInline('')).toBe('');
  });
});

// The Swift Programming Language, Lexical Structure, "Keywords and Punctuation" (swiftlang/swift-book main):
// declarations, statements, expressions and types, and patterns; plus `Type` and `Protocol`, which the same
// section says must be backticked as member names (checked with Swift 6.4: unescaped they don't compile).
const SWIFT_RESERVED = [
  'associatedtype', 'borrowing', 'class', 'consuming', 'deinit', 'enum', 'extension', 'fileprivate', 'func',
  'import', 'init', 'inout', 'internal', 'let', 'nonisolated', 'open', 'operator', 'precedencegroup', 'private',
  'protocol', 'public', 'rethrows', 'static', 'struct', 'subscript', 'typealias', 'var',
  'break', 'case', 'catch', 'continue', 'default', 'defer', 'do', 'else', 'fallthrough', 'for', 'guard', 'if',
  'in', 'repeat', 'return', 'switch', 'throw', 'where', 'while',
  'Any', 'as', 'await', 'false', 'is', 'nil', 'self', 'Self', 'super', 'throws', 'true', 'try',
  '_', 'Type', 'Protocol',
];

// kotlinlang.org/docs/keyword-reference.html, "Hard keywords", identifier-shaped ones (28; `as?`, `!in`, `!is` aren't).
const KOTLIN_HARD = [
  'as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is', 'null',
  'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var',
  'when', 'while',
];

describe('identifiers', () => {
  it('swiftIdentifier backticks reserved words and validates', () => {
    expect(swiftIdentifier('class')).toBe('`class`');
    expect(() => swiftIdentifier('1abc')).toThrow(EscapeError);
    for (const kw of SWIFT_RESERVED) expect(swiftIdentifier(kw)).toBe(`\`${kw}\``);
    // contextual keywords are plain identifiers outside their context
    for (const id of ['textDefault', 'get', 'set', 'some', 'any', 'async', 'package', 'type', 'radius2xl', '__x']) {
      expect(swiftIdentifier(id)).toBe(id);
    }
  });

  it('kotlinIdentifier backticks hard keywords and underscore-only names, and validates', () => {
    expect(kotlinIdentifier('object')).toBe('`object`');
    expect(() => kotlinIdentifier('a-b')).toThrow(EscapeError);
    expect(KOTLIN_HARD).toHaveLength(28);
    for (const kw of KOTLIN_HARD) expect(kotlinIdentifier(kw)).toBe(`\`${kw}\``);
    // Kotlin reserves _, __, ...; backticked they compile (JetBrains/kotlin compiler/testData/diagnostics/tests/Underscore.kt)
    expect(kotlinIdentifier('_')).toBe('`_`');
    expect(kotlinIdentifier('___')).toBe('`___`');
    // soft and modifier keywords are plain identifiers
    for (const id of ['textDefault', 'value', 'data', 'open', 'get', 'by', 'field', '_a', 'a_']) {
      expect(kotlinIdentifier(id)).toBe(id);
    }
  });

  it.each([
    ['swiftIdentifier', swiftIdentifier],
    ['kotlinIdentifier', kotlinIdentifier],
  ] as const)('%s throws EscapeError on anything that is not an ASCII identifier', (_name, fn) => {
    // test input
    for (const bad of ['', '1abc', 'a-b', 'a b', 'a.b', '`a`', 'é', 'a\n', 'a\u0000', 'a$b', 'class`']) {
      const err = thrown(() => fn(bad));
      expect(err).toBeInstanceOf(EscapeError);
      expect((err as Error).name).toBe('EscapeError');
    }
  });

  it.each([
    ['swiftIdentifier', swiftIdentifier],
    ['kotlinIdentifier', kotlinIdentifier],
  ] as const)('%s error names the length and first bad code point, never the raw input', (_name, fn) => {
    const rlo = String.fromCharCode(0x202e);
    // test input
    const msg = (thrown(() => fn(`a${rlo}b`)) as Error).message;
    expect(msg).not.toContain(rlo);
    expect(msg).toContain('length 3');
    expect(msg).toContain('U+202E at index 1');
    expect((thrown(() => fn('1abc')) as Error).message).toContain('U+0031 at index 0');
    expect((thrown(() => fn('a\u0000')) as Error).message).toContain('U+0000 at index 1');
    expect((thrown(() => fn('ab🙂')) as Error).message).toContain('U+1F642 at index 2');
    expect((thrown(() => fn('')) as Error).message).toContain('empty');
  });

  it('cssIdent throws EscapeError on a lone surrogate', () => {
    // test input
    for (const bad of [`a${String.fromCharCode(0xd800)}b`, String.fromCharCode(0xdc00), `x${String.fromCharCode(0xd83d)}`]) {
      const err = thrown(() => cssIdent(bad));
      expect(err).toBeInstanceOf(EscapeError);
      expect((err as Error).name).toBe('EscapeError');
    }
  });

  it('cssIdent follows CSS.escape', () => {
    expect(cssIdent('1a')).toBe('\\31 a');
    expect(cssIdent('-')).toBe('\\-');
    expect(cssIdent('-1a')).toBe('-\\31 a');
    expect(cssIdent('--a')).toBe('--a');
    expect(cssIdent('izzy-color-text-default')).toBe('izzy-color-text-default');
    expect(cssIdent('a b.c#d')).toBe('a\\ b\\.c\\#d');
    expect(cssIdent('\u0000')).toBe('\uFFFD');
    expect(cssIdent('a\u0001\u001f\u007fb')).toBe('a\\1 \\1f \\7f b');
    expect(cssIdent('é_🙂')).toBe('é_🙂');
    expect(cssIdent('')).toBe('');
  });
});
