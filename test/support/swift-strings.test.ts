// The scanner of the example's Swift sources (swift-strings.ts). Every source here is a test input.
import { describe, expect, it } from 'vitest';
import { scanSwift } from './swift-strings.js';

const values = (text: string) => scanSwift(text, 'Test.swift').literals.map((l) => l.value);

describe('scanSwift', () => {
  it.each([
    ['a label holding " //"', 'Text("BLOG // all of it")', ['BLOG // all of it']],
    ['a label holding "/*"', 'Text("a /* b") + Text("c */ d")', ['a /* b', 'c */ d']],
    ['a comment holding a quote', '// say "hi\nText("BLOG") // it\'s "here"', ['BLOG']],
    ['a line comment holding "/*" and "#/"', '// a /* b #/ c\nText("BLOG")', ['BLOG']],
    ['a division', 'let half = width / 2\nText("BLOG")', ['BLOG']],
    ['an escaped quote', 'Text("a \\"b\\" c")', ['a "b" c']],
    ['escapes', 'Text("a\\\\")\nText("\\u{e9}\\t\\n")', ['a\\', '\u00e9\t\n']],
    ['an empty literal', 'let email = ""\nText("BLOG")', ['', 'BLOG']],
  ])('%s', (_what, text, expected) => {
    expect(values(text)).toEqual(expected);
  });

  it('keeps every position: comments become spaces, and the masked text has no literal content', () => {
    const text = 'a // x "y"\n     Text("table: 1") // z\nb';
    const { code, masked, literals } = scanSwift(text, 'Test.swift');
    expect(code).toBe('a         \n     Text("table: 1")     \nb');
    expect(masked).toBe('a         \n     Text("        ")     \nb');
    expect(literals).toEqual([{ value: 'table: 1', start: 21, line: 2 }]);
  });

  it.each([
    ['a multi-line literal', 'let x = 1\nText("""\n    Everything\n    """)', 'Test.swift:2: a multi-line string literal'],
    ['a raw literal', 'Text(#"Everything"#)', 'Test.swift:1: a raw string literal'],
    ['a raw multi-line literal', 'Text(##"""\nEverything\n"""##)', 'Test.swift:1: a raw string literal'],
    ['interpolation', 'Text("\\(count) services")', 'Test.swift:1: a string with interpolation'],
    ['a literal that does not end on its line', 'Text("Everything\n")', 'Test.swift:1: a string that does not end on its line'],
    // review 2 of #185: a comment sign inside a regex literal hid the text between two of them
    ['a text between two extended regex literals', 'let _ = #/a/*/#\nText("Everything")\nlet _ = #/a*/b/#', 'Test.swift:1: an extended regex literal'],
    ['an extended regex literal with more signs', 'Text("BLOG")\nlet _ = ##/a/##', 'Test.swift:2: an extended regex literal'],
    ['a block comment', 'let x = 1\n/* Text("BLOG") */', 'Test.swift:2: a block comment'],
    ['a block comment after code', 'let x = 1 /* one */', 'Test.swift:1: a block comment'],
    ['a regex literal that ends like a line comment', 'let _ = /a\\//; Text("Everything")', 'Test.swift:1: a slash that may open a regex literal'],
    ['a regex literal holding a quote', 'let _ = /"/; Text("Everything"); let _ = /"/', 'Test.swift:1: a slash that may open a regex literal'],
    ['an unknown escape', 'Text("a\\q")', 'Test.swift:1: an unknown escape'],
    // review 1 of the Compose proof, 4: Swift too ends a line comment at a bare carriage return
    ['a text after a carriage return in a comment', 'let x = 1\n// note\rText("Everything")\n', 'Test.swift:2: a carriage return with no line feed'],
  ])('refuses %s, with its file and line', (_what, text, message) => {
    expect(() => scanSwift(text, 'Test.swift')).toThrow(message);
  });

  it('reads Windows line ends as one line end each', () => {
    const { literals } = scanSwift('// note\r\nText("BLOG") // one\r\nText("ABOUT")\r\n', 'Test.swift');
    expect(literals.map((l) => [l.value, l.line])).toEqual([['BLOG', 2], ['ABOUT', 3]]);
  });
});
